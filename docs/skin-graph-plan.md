# Plan — Skin Graph : modéliser par squelette à rayons (Dust3D / Skin modifier)

Statut : proposition, à valider (décisions ouvertes en §7).
Références : Dust3D (usage : nœuds + rayons, miroir, mesh quad + rig
automatique) ; Blender Skin modifier (rayon par sommet, hull aux
embranchements, Subdivision Surface derrière) ; Bærentzen et al. 2012,
« Converting skeletal structures to quad dominant meshes » (SQM), pour
l'algorithme des jonctions.

---

## 0. Constat

Tsuji a déjà presque toutes les pièces, dispersées :

| Brique | Où | Ce qu'elle apporte | Ce qui manque |
|---|---|---|---|
| Nœud Skeleton | `nodes/skeleton.ts`, `ik/skeletonEdit.ts`, `three/skeletonEditor.ts` | Arbre de joints (`pointsList`, `parents`, `names`), édition viewport : add / subdivide / delete / mirror, mode Pose, `publishRig` | Pas de rayon par joint, pas de surface |
| Skin | `nodes/skin.ts`, `ik/skinning.ts` | Bind mesh ↔ rig, poids auto, dual quat, weight paint | Rien : il suffit de lui fournir mesh + rig |
| Hull | `mesh/modelingAlgos.ts` → `convexHull`, `hullMesh` | Coque convexe 3D, fusion des faces coplanaires | — |
| Subdivision | `subdivision.ts` → `catmullClarkSubdivide` | Catmull-Clark sur `IndexedMesh` | — |
| PolyMesh | `quadMesh.ts` | Maillage n-gones transporté dans `userData.quadMesh`, éditable par Edit Mesh | — |
| Arbre SDF | `mesh/sdfTree.ts`, `three/sdfRaymarch.ts`, `wasm/kernels/src/lib.rs` | Primitives, union lisse, mirror, raymarch, mailleur hors thread | Primitive **round cone** (capsule à deux rayons) |

**Le chaînon manquant : un nœud qui lit un squelette à rayons et en sort une
surface**, en quads propres, avec son rig déjà prêt.

**Objectif :** poser des joints, régler leurs rayons, obtenir en direct un
mesh quad lisse, éditable (Edit Mesh), riggé (Skin), exportable. Une sortie
SDF en option pour le blocking organique et le CSG.

---

## 1. Décisions d'architecture (à valider)

### D1 — Un nouveau nœud `model/skin-graph`, frère du Skeleton
Même stockage que Skeleton (`pointsList`, `parents`, `names`) plus des
données par joint. On réutilise `skeletonEdit.ts` et `skeletonEditor.ts`
tels quels ; le nœud n'ajoute que la poignée de rayon.

Pourquoi pas « Skeleton + un nœud Skin Surface en aval » : le rayon se règle
dans le viewport sur le joint lui-même. Le séparer obligerait à éditer deux
nœuds pour un seul geste. En revanche le nœud **publie** son rig
(`publishRig`), donc il se comporte aussi comme un Skeleton pour tout le
reste du graphe.

```ts
interface SkinJoint {           // stocké en listes parallèles, comme Skeleton
  position: Vec3;
  radius: number;              // rayon principal
  scale: [number, number];     // ellipse : facteurs X/Z du ring (1,1 = rond)
  roll: number;                // rotation du ring autour de l'os, radians
  cap: "round" | "flat";       // forme du bout si le joint est une extrémité
}
```

Params : `radii`, `ringScales`, `rolls`, `caps` (listes alignées sur
`pointsList`), `sides` (4 | 6 | 8, défaut 4), `subdiv` (0–3, défaut 2),
`symmetry` (none | x), `output` (Quads | SDF), `smoothJunctions` (0–1).

### D2 — Graphe = arbre (v1)
`readSkeleton` casse déjà les cycles. Dust3D et Blender acceptent les
boucles ; on les reporte en v2 (§6). Un arbre garantit un rig valide sans
cas particulier.

### D3 — Symétrie à l'évaluation, pas dans les données
`symmetry: x` : les joints de x > ε sont dupliqués par miroir au moment
d'évaluer ; les joints sur le plan (|x| ≤ ε) sont partagés. On édite une
moitié, l'autre suit. (`mirrorJoints` reste disponible pour « appliquer »
la symétrie et rendre les deux côtés indépendants.)

### D4 — Deux sorties, une source
- **Quads** : générateur explicite (§3). Sortie PolyMesh + rig.
- **SDF** : chaque os devient un round cone, le tout combiné par union lisse
  (`blend = smoothJunctions × rayon moyen`), le tout sort comme les autres
  nœuds SDF (`userData.sdfTree`). On peut donc le combiner, le creuser, le
  déplacer… La topologie n'est pas propre, mais le résultat est robuste dans
  tous les cas, y compris les angles serrés où le hull échoue.

---

## 2. Phase 1 — Sortie SDF (la plus courte)

1. Primitive `roundCone` dans `SDF_SHAPES` : `size = [r1, halfLength, r2]`,
   axe +Y, formule d'Inigo Quilez. À ajouter dans **les trois
   évaluateurs** (sinon divergence JS / GPU / WASM) :
   - `mesh/sdfTree.ts` (JS, programme compilé),
   - `three/sdfRaymarch.ts` (`SHAPE_FN` + fonction GLSL),
   - `wasm/kernels/src/lib.rs` (+ test d'égalité JS ≡ Rust comme pour surface nets).
2. Nœud `model/skin-graph` avec l'édition Skeleton + poignée de rayon
   (§5), `output: SDF` seulement.
3. `skinGraphToSdfTree(joints) → SdfTree` : un round cone par os, une sphère
   pour un joint isolé, `op: union` n-aire avec blend, `domain: mirror` si
   symétrie (au lieu de dupliquer les joints).
4. Couleur par joint (optionnelle) → `color` du round cone.

Livrable : on sculpte une créature en blobs, rendu raymarché, mesh au
repos. Sert de référence visuelle pour la phase 2.

---

## 3. Phase 2 — Générateur quads

Entrée : joints (après symétrie). Sortie : `PolyMesh` de quads (quelques
triangles possibles aux jonctions), avant subdivision.

### 3.1 Découpe en chaînes
- Degré de chaque joint (parent + enfants).
- **Chaîne** = suite maximale de joints de degré 2 entre deux joints
  « nœuds » (degré 1 = bout, degré ≥ 3 = jonction).
- Cas dégénérés : un joint seul → `createQuadSphere(radius)` ; deux joints →
  une chaîne bout-à-bout.

### 3.2 Repères sans torsion
- Pour chaque chaîne, repère de départ au premier nœud : tangente = direction
  de l'os, normale = projection d'un « up » de référence (le roll du joint
  appliqué), binormale = produit vectoriel.
- **Transport parallèle** (rotation minimisante) le long de la chaîne ; aux
  joints de degré 2 la tangente est la bissectrice des deux os (ring incliné
  de moitié, comme Blender).
- Si la chaîne finit sur une jonction, l'écart de torsion avec le repère
  imposé là-bas est **réparti linéairement** sur les rings de la chaîne.

### 3.3 Rings
- Un ring de `sides` sommets par joint de degré 2, rayon = `radius`, ellipse
  `scale`, rotation `roll`.
- Rings intermédiaires optionnels sur les os longs (longueur / rayon > seuil)
  pour que la subdivision ne pince pas ; rayon interpolé.
- Entre deux rings consécutifs : `sides` quads (pont simple, sommets appariés
  dans l'ordre du repère transporté → pas de vrille).

### 3.4 Bouts (degré 1)
- `cap: flat` : le ring se ferme par un n-gone (un quad si `sides = 4`).
- `cap: round` : un ring réduit (~0,7 × r) placé à ~0,6 × r au-delà du joint,
  puis le n-gone. Catmull-Clark arrondit en dôme.

### 3.5 Jonctions (degré ≥ 3) — le cœur, approche SQM / Blender
1. Pour chaque os incident, placer un ring **à distance `d` du joint** le
   long de l'os (`d ≈ radius de la jonction`, borné par la moitié de l'os).
2. Rassembler tous les sommets de ces rings → `convexHull(points, false)`
   (triangles, pas de fusion coplanaire ici).
3. Supprimer les faces du hull dont **tous** les sommets appartiennent au
   même ring : ce sont les « bouchons », qui deviennent les ouvertures où se
   raccordent les chaînes.
4. Vérifier que chaque ring forme bien un trou à `sides` arêtes de bord ;
   sinon (un sommet de ring tombé à l'intérieur du hull) → §3.6.
5. **Quadrangulation** : appariement glouton de triangles adjacents en
   quads, en préférant la paire la plus plane et la moins allongée, sans
   jamais fusionner à travers une arête de ring. Les triangles restants
   restent des triangles (Catmull-Clark les absorbe).
6. Recoller : les sommets des rings de jonction **sont** les premiers rings
   des chaînes (indices partagés, pas de soudure après coup).
7. Le repère imposé à chaque chaîne depuis une jonction : choisir le roll du
   ring qui aligne ses sommets sur les arêtes du hull les plus proches
   (minimise les triangles en 5) ; en pratique, aligner la normale du ring
   sur la projection du centroïde des autres os.

### 3.6 Robustesse des jonctions
- **Os trop proches en angle** (< ~35°) : leurs rings se recouvrent et
  l'un passe dans le hull. Remède 1 : repousser les deux rings le long de
  leur os jusqu'à séparation (au plus la demi-longueur d'os). Remède 2 :
  fusionner virtuellement les deux os en un seul jusqu'au point de séparation
  (ce que fait Dust3D).
- **Jonction plate** (tous les os dans un plan) : le hull est dégénéré.
  Ajouter deux points « pôles » au-dessus et au-dessous du joint à ±radius
  le long de la normale du plan avant le hull.
- Dernier recours : signaler un warning sur le nœud (comme
  `warnMeshRequired`) et pointer vers la sortie SDF.

### 3.7 Finition
- UV : `boxProjectUVs` en v1 ; v2 : UV cylindriques par chaîne avec seam
  marquée (`seamEdges`) sur la ligne du sommet 0 des rings.
- `subdiv` niveaux de `catmullClarkSubdivide`, puis conversion
  `quadMeshToBufferGeometry`. Le PolyMesh **avant** subdivision est aussi
  mis à disposition (sortie `Cage`) pour Edit Mesh / low-poly.
- Shading smooth.

### 3.8 Fait (phase 2) — écarts au plan
- Code : `mesh/skinQuads.ts` (cage), sortie `Output: Mesh | SDF` du nœud
  (Mesh par défaut), champs `Sides` (4), `Subdivisions` (2), `Ends`.
- Pas de sortie `Cage` séparée : `Subdivisions = 0` donne la cage.
- Rings agrandis de 1 / facteur limite CC (≈ 0,66 pour 4 côtés) quand on
  subdivise, pour que la surface lisse ait le rayon des joints (≈ SDF).
- §3.6 : seul le remède 1 (anneaux repoussés, ×1,3 par essai, au plus
  0,45 de l'os vers une jonction / 0,8 sinon) ; pas de pôles (les anneaux
  perpendiculaires suffisent à rendre le hull non dégénéré).
- Pont entre anneaux : décalage cyclique de moindre distance, en plus du
  twist réparti — robuste aux écarts résiduels.
- Pas encore : roll / scale elliptique par joint, UV cylindriques, mise à
  l'échelle des anneaux inclinés aux coudes.

---

## 4. Phase 3 — Rig et poids exacts

- `publishRig` avec `parents` / `points` : le nœud Skin bind directement,
  sans Skeleton séparé. Le mode Pose du Skeleton est repris tel quel.
- **Poids par construction** : chaque sommet de ring connaît son os (et sa
  position paramétrique t dans l'os) → poids linéaires entre l'os et son
  voisin près des joints ; sommets de jonction → poids répartis entre les os
  incidents selon la distance aux rings. Plus fiable que les poids auto par
  distance sur les jonctions. Exporté comme `SkinWeights` ; le Skin les
  prend à la place des poids auto s'ils sont présents (même mécanisme que
  `importSkinWeights`).
- Les poids suivent la subdivision (moyennes Catmull-Clark appliquées aux
  poids comme aux positions).

### 4.1 Fait (phase 3) — écarts au plan
- Sortie `Rig` séparée (Group vide portant `userData.rig`) plutôt que le rig
  publié sur le mesh : pas de double affichage dans Skin. Câblage :
  Mesh → Skin.Geometry, Rig → Skin.Rig.
- Mode Edit / Pose repris du Skeleton (retiré depuis, voir §5.1).
- Poids : anneau sur un os = cet os ; anneau à un joint = ½ / ½ entre les
  deux os ; anneau de jonction sur un os enfant = ½ enfant / ½ os porté par
  la jonction. Subdivision : CC est linéaire → les poids passent dans
  `catmullClarkQuadMesh` comme des positions, 3 os à la fois.
- Portés par `geometry.userData.skinWeights` (+ `parents`) ; Skin les prend
  en `Automatic` si le rig correspond (option `By distance` pour forcer).
- Symétrie : le rig publie le squelette miroir.
- Robustesse §3.6 : un os trop fin pour rester sur le hull d'une grosse
  jonction (bras de T-rex) est **détaché** : sa chaîne part de l'intérieur
  du corps avec un bout rond. Plus de jonctions cassées sur ces cas.
- Template `Cute T-rex` (champ Template, presets).

---

## 5. Phase 4 — UX viewport

Reprend `skeletonEditor.ts` (ops `add`, `subdivide`, `delete`, `mirror`,
sélection parent / enfants) et ajoute :
- **Rayon** : anneau-poignée autour du joint sélectionné, drag = rayon ;
  raccourci `S` (scale) façon Blender ; molette + modificateur.
- **Extrude** : Ctrl/Cmd-clic dans le vide = nouveau joint enfant du joint
  actif, au clic projeté sur le plan de vue passant par le joint actif, rayon
  hérité (le geste Dust3D).
- **Insert** : clic sur un os = subdivide à cet endroit (déjà
  `subdivideBone`, à paramétrer par t).
- Ellipse / roll : deux poignées secondaires sur le ring affiché.
- Aperçu : rings en filaire (guides de sélection) + surface en direct.
- Plan de symétrie affiché quand `symmetry: x`.
- Image de référence : hors périmètre (déjà possible avec un plan texturé).

### 5.1 Fait (phase 4) — écarts au plan

- **Rayon** :
  - `S` sur des joints choisis : modal façon Blender, rayon × (distance souris
    au centre écran des joints / distance de départ). Clic ou Entrée valide,
    Échap ou clic droit restaure. Le `S` du gizmo reste pour le reste.
  - Anneau-poignée : chaque joint a un anneau face caméra à son rayon (gris,
    rose épais si choisi). Presser à ±6 px de l'anneau d'un joint choisi =
    même modal, fini au relâcher.
  - `Alt` + molette : × e^(−0.0015·deltaY) par cran ; une rafale (< 500 ms)
    = un seul undo, cumulée localement (les crans arrivent plus vite que le
    graphe ne rend les params).
- **Extrude** : Cmd-clic (pas de drag, hors poignée) = `extrudeJointAt`,
  enfant du joint actif au point cliqué sur le plan de vue passant par lui,
  rayon hérité, devient actif → clics successifs = chaîne. Ctrl-clic non
  retenu : sur macOS c'est le clic droit, déjà neutralisé par le viewport.
- **Insert** : double-clic sur un os (lignes fines de l'overlay) =
  `insertJointOnBone` à t (`subdivideBone` prend t), rayon interpolé ;
  `boneAtScreen` ignore les bouts de l'os (là, c'est une poignée).
- **Aperçu** : anneaux + os dans `jointRingOverlay.ts` (LineSegments2, par-dessus
  la scène) ; la surface se met à jour en direct comme avant.
- **Plan de symétrie** : plan YZ du repère du nœud, translucide, taillé sur
  le corps, quand `symmetry` est coché.
- **Mode Pose retiré** du Skin Graph, avec la barre du bas (Edit / Pose, rayon,
  nom) : la sortie Rig publie les joints tels quels. `upgradeParams` ramène un
  fichier enregistré en Pose à sa pose de repos. Le nœud Skeleton garde son mode.
- **Symétrie près du plan** : un joint à moins de 0,5 × son rayon du plan est
  posé dessus (`MIRROR_WELD`) si toute sa chaîne jusqu'à la racine l'est aussi ;
  sinon il garde son jumeau. Le ring d'une jonction ne dépasse un joint que
  si la jonction le couvre (`BARE_REACH`), et un ring abandonné entraîne son miroir.
- **Non fait** : ellipse / roll — il faut d'abord un modèle de données
  (rayon 2 + angle par joint, sections elliptiques dans `skinQuads`). Reporté.
- Limite connue : avec Subdivisions > 0, un joint très gros entre deux petits
  reste sous son anneau (Catmull-Clark tire vers les rings voisins ; le
  `ringLimitFactor` ne corrige que la contraction dans l'anneau). La sortie
  SDF, elle, colle aux rayons.

---

## 6. Hors v1 (v2+)

- **Cycles** dans le graphe (anses, boucles) : chaînes fermées, rig coupé
  par un arbre couvrant.
- Rayon variable le long d'un os via courbe de profil (`CurveProfileEditor`).
- Parties séparées dans un même nœud (Dust3D « parts ») avec union / CSG
  entre parties via la sortie SDF.
- Re-topologie de la sortie SDF par la cage quad (projection des sommets
  de la cage sur l'iso-surface).
- Déformations de pose prises en compte avant la génération (sculpter en
  pose).

---

## 7. Décisions ouvertes

1. Nom du nœud : « Skin Graph », « Sculpt Skeleton », « Armature Mesh » ?
2. `sides` par défaut 4 (Blender, le plus léger) ou 8 (plus rond sans subdiv) ?
3. Symétrie à l'évaluation (D3) suffit-elle, ou veut-on aussi un miroir
   « collé » (édition d'un côté reflétée en direct dans les données) ?
4. Le nœud Skeleton existant gagne-t-il aussi les rayons (un seul nœud,
   avec mode « surface on/off ») au lieu d'un nœud frère ?
5. Ordre des phases : 1 → 2 → 3 → 4, ou UX (4) dès la phase 1 pour éprouver
   le geste tôt ? Recommandation : rayon + extrude (§5) dès la phase 1.

---

## 8. Tests

- `skinGraph.test.ts` : chaîne simple (nb de quads = sides × (rings − 1) +
  caps), jonction en T et en Y (hull fermé, variété 2-manifold, aucun bord
  libre, Euler χ = 2 pour un arbre), angles serrés (pas de sommet de ring à
  l'intérieur), jonction plate, joint isolé.
- Pas de vrille : angle entre sommet 0 de rings consécutifs < seuil.
- Symétrie : maillage miroir ≡ maillage avec joints dupliqués à la main.
- `roundCone` : JS ≡ GLSL (échantillons) ≡ Rust (bit à bit, comme
  `surfaceNets.fixtures.ts`).
- Poids : somme = 1, sommet de milieu d'os → 100 % son os.
