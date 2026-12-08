# Plan — modélisation SDF analytique non destructive

Statut : proposition, à valider (décisions ouvertes en §6).
Références : MagicaCSG (ephtracy) pour l'usage — pile de primitives, blend
lisse, couleur par primitive, rendu raymarché, export mesh ; Inigo Quilez
(« distance functions », « smooth minimum ») pour les formules.

---

## 0. Constat

Tsuji a déjà les deux moitiés d'un modeleur SDF, mais elles ne se parlent pas.

| Brique | Où | Ce qu'elle apporte | Ce qui manque |
|---|---|---|---|
| Pile SDF sur grille (phase 8) | `nodes/volumeNodes.ts`, `mesh/sdfGrid.ts` | mesh-to-sdf, points-to-sdf, combine lisse, offset, smooth, noise, sdf-to-mesh, voxel-remesh ; transport dans `geometry` via `userData.sdfGrid` | Grille dense plafonnée à 128³, thread principal, arêtes vives arrondies à ~1 voxel, pas de rendu exact |
| Raymarch GPU des metaballs | `nodes/metaballsRaymarch.ts` | Patch du matériau three (PBR, `gl_FragDepth`, ombres reçues, depth/distance materials pour les ombres portées), boîte englobante, éléments en texture float | Le champ est une somme de bosses (blobs), pas une distance signée ; codé en dur dans `RAYMARCH_GLSL` |
| Surface Nets hors thread | `offthread/surfaceNets.ts`, `wasm/kernels/src/surface_nets.rs` | Maillage par briques, normales analytiques, couleurs par élément, JS ≡ Rust testé bit à bit | Ne sait évaluer que le champ des blobs |
| Ops de déformation | `nodes/` deform (Twist/Bend/Taper) | Vocabulaire et paramètres connus des utilisateurs | Opèrent sur des sommets, pas sur un domaine |

**Le chaînon manquant : un arbre SDF analytique** — des primitives exactes
combinées par des opérateurs booléens lisses, évaluable en tout point sans
grille, à la fois sur GPU (aperçu) et sur CPU (maillage, export).

**Objectif :** sculpter par primitives et blends, tout reste éditable ;
aperçu raymarché exact à 60 fps pendant qu'on déplace une primitive ; mesh
propre en sortie, branchable sur tout le reste du graphe.

---

## 1. Décisions d'architecture (à valider)

### D1 — Une valeur `SdfTree`, transportée dans `geometry`
Même choix que la phase 8 pour `sdfGrid` : pas de nouveau socket. La sortie
est un `THREE.Mesh` dont la géométrie est l'iso-surface (aperçu, ou mesh
réel quand le worker a fini) et dont `userData.sdfTree` porte l'arbre.

```ts
type SdfTree = SdfShape | SdfOp | SdfDomain;

interface SdfShape {
  kind: "shape";
  shape: "sphere" | "box" | "cylinder" | "capsule" | "torus" | "cone" | "ellipsoid" | "plane";
  size: Vec3;          // sens selon la forme (rayon, demi-taille, hauteur…)
  round: number;       // arrondi des arêtes (box, cylinder, cone)
  matrix: number[];    // 16, local → monde de la primitive (inverse calculée une fois)
  color: Vec3 | null;  // null = ne colore pas (utile pour les soustractions)
}

interface SdfOp {
  kind: "op";
  op: "union" | "subtract" | "intersect";
  blend: number;       // rayon de smooth-min, 0 = booléen dur
  children: SdfTree[]; // n-aire, appliqué de gauche à droite (sémantique « pile »)
}

interface SdfDomain {
  kind: "domain";
  domain: "mirror" | "repeat" | "twist" | "bend" | "shell" | "displace";
  params: number[];
  matrix: number[];    // repère de l'opération
  child: SdfTree;
}
```

- Immuable une fois émis, comme `sdfGrid` : les caches aval se fondent sur l'identité et la signature.
- **Deux signatures** : `topologyKey` (forme de l'arbre : types, ops, domaines, ordre) et `paramKey` (toutes les valeurs). La première pilote la recompilation GLSL, la seconde le remaillage.
- Hash incrémental, pas de `JSON.stringify` (cf. transverse du plan paramétrique).

### D2 — Un seul évaluateur, trois cibles
L'arbre est compilé une fois en **liste d'instructions** (bytecode à pile,
`Float32Array`) : `PUSH_SHAPE i`, `OP union k`, `DOMAIN twist`… Cette forme
plate sert de source commune à :

1. **GLSL** : générateur de code qui déroule la liste en une fonction `float sdTree(vec3 p, out vec3 col)`. Les *valeurs* (matrices, tailles, blends, couleurs) sont lues dans une texture float indexée par instruction. Recompilation seulement si `topologyKey` change ; déplacer une primitive = mise à jour de texture.
2. **JS** : interpréteur du bytecode (`offthread/sdfTree.ts`), utilisé par le worker et en headless/export.
3. **Rust/WASM** : même interpréteur, testé contre le JS comme Surface Nets aujourd'hui.

Pas d'évaluation de l'arbre objet en profondeur : le bytecode est ce qui
traverse `postMessage` (typed arrays transférables).

### D3 — Couleur blendée avec la distance
Chaque op lisse calcule aussi le facteur de mélange `h` du smooth-min
polynomial et mélange les couleurs des deux branches avec. Une primitive
`color: null` laisse la couleur de l'autre branche intacte (soustraction qui
« creuse » sans teinter). Sortie : couleurs de vertex sur le mesh, `blobColor`
équivalent dans le shader.

### D4 — Le raymarch réutilise le patch des metaballs
On extrait de `metaballsRaymarch.ts` la mécanique générique (bind/unbind sur
le matériau existant, varyings recalculés au point d'impact, `gl_FragDepth`,
depth/distance materials) dans un module `three/raymarchMaterial.ts`
paramétré par :

- le GLSL du champ (`float field(vec3 p)`, `vec3 fieldColor(vec3 p)`) ;
- la méthode d'avance : *sphere tracing* (pas = distance, sûr car Lipschitz ≤ 1) pour les SDF, *pas fixe + bissection* pour les blobs actuels ;
- la boîte englobante et la clé de programme.

Les metaballs deviennent un client de ce module ; leur comportement ne
change pas (`metaballsRaymarch.test.ts` comme filet).

### D5 — Maillage hors thread, élagué par Lipschitz
Nouveau job `sdfTree` dans `offthread/kernels.ts` :
`{ bytecode, values, bounds, voxel } → MeshBuffers`.

- Grille en briques (comme `surfaceNets.ts`). Pour chaque brique, on évalue
  la distance au centre : si `|d| > demi-diagonale`, la brique est
  entièrement dedans ou dehors et n'est jamais échantillonnée.
  → coût proportionnel à la *surface*, pas au volume : 256³ et 512³ deviennent raisonnables.
- Normales = gradient central du champ, couleurs = `fieldColor` au sommet.
- Réutilise `requestJob` : l'aperçu raymarché est immédiat, le mesh arrive
  quand il arrive. En mode « raymarch » sans sortie branchée, aucun job
  ne tourne (même règle que `wantsRaymarch` des metaballs).

### D6 — Ponts avec la pile phase 8
- `readVolumeInput` sait lire un `sdfTree` : il le **rasterise** en `SdfGrid`
  à la résolution du node (via `resampleGrid` + l'interpréteur JS). Offset,
  Smooth, Noise, Combine avec un mesh importé acceptent donc un arbre sans
  changement.
- Dans l'autre sens (plus tard, §4 phase 5) : une feuille `grid` dans l'arbre,
  échantillonnée en texture 3D sur GPU et en trilinéaire sur CPU. Permet de
  blender un mesh importé avec des primitives analytiques.

---

## 2. Nodes

Catégorie `volume` (`Volumes (SDF)`), à côté des nodes grille.

| Node | Rôle | Entrées / paramètres principaux |
|---|---|---|
| `volume/sdf-shape` | Une primitive | Forme, taille, arrondi, couleur, transform (gizmo standard) |
| `volume/sdf-combine` | A ∘ B (… N) | Op (union / subtract / intersect), Blend, entrées multiples |
| `volume/sdf-stack` | Pile de calques à la MagicaCSG, dans un seul node | Liste ordonnée : forme, op, blend, couleur, transform par calque ; calque actif édité au gizmo |
| `volume/sdf-mirror` | Symétrie de domaine | Plan (axe + offset), lisse |
| `volume/sdf-repeat` | Répétition de domaine | Pas, nombre (fini / infini borné), axe(s) |
| `volume/sdf-twist`, `volume/sdf-bend` | Déformation de domaine | Mêmes noms et paramètres que les deform maillage |
| `volume/sdf-shell` | Coque (onion) | Épaisseur |
| `volume/sdf-display` *(ou param commun)* | Choix d'affichage | `raymarch` / `mesh`, résolution, voxel, relax |

Tous les nodes acceptent un arbre en entrée `geometry` et en ressortent un.
`volume/sdf-to-mesh` existant gagne un chemin arbre → job `sdfTree`.

**`sdf-stack` vs chaîne de nodes.** La chaîne est plus « tsuji »
(paramétrable, branchable sur des listes). Le stack est l'expérience
MagicaCSG : on ajoute un calque, on le déplace, on règle le blend, sans
toucher au graphe. Les deux produisent le même `SdfTree` ; on peut empiler
un stack dans une chaîne et inversement.

---

## 3. UX viewport

- **Gizmo par calque** dans `sdf-stack` : clic dans le viewport → raycast
  analytique (sphere tracing CPU depuis la caméra) → calque dont la
  contribution domine au point touché → sélectionné et gizmo affiché.
- **Fantômes** : les primitives soustractives et à blend fort dessinées en
  fil de fer quand le calque est actif, sinon invisibles.
- **Badge** : nombre de primitives, profondeur, temps de march moyen.
- Le mode raymarch respecte l'éclairage, l'environnement et les ombres de la
  scène (hérité de D4), donc pas de « mode aperçu » séparé.

---

## 4. Phases

### Phase 1 — Arbre et ponts (S) — livrée (2026-12-02)

> Code : `mesh/sdfTree.ts` (types, programme plat de 24 floats par enregistrement, évaluateur distance + couleur, bornes, rasterisation, maillage coloré), `nodes/sdfTreeNodes.ts` (`volume/sdf-shape`, `volume/sdf-csg` à 4 entrées A–D), pont dans `readVolumeInput` (`volumeNodes.ts`). SDF Shape est sélectionnable au gizmo et garde sa transform sur l'objet : le déplacer ne remaille pas. Démo « SDF Sculpt (analytic CSG) ». Tests : `mesh/sdfTree.test.ts`, `nodes/sdfTreeNodes.test.ts`.
>
> Écarts au plan : pas de primitive `plane` (bornes infinies, à revoir avec les domaines en phase 5) ; la chaîne a été retenue (question §6.1), le stack reste en phase 4.

- Types `SdfTree`, signatures, compilation en bytecode, interpréteur JS.
- Distances exactes des primitives (formules IQ), smooth union/sub/intersect avec couleur.
- Nodes `sdf-shape`, `sdf-combine`.
- Rasterisation arbre → `SdfGrid` dans `readVolumeInput` ; sortie = iso-surface via `sdfToPolyMesh` existant (main thread, 128³) pour avoir un résultat visible tout de suite.
- **Tests** : distance de chaque primitive vs formule de référence ; Lipschitz ≤ 1 échantillonné ; blend k=0 ≡ min/max ; couleurs aux deux extrêmes du blend ; une démo minimale qui passe `demos.test.ts`.

### Phase 2 — Raymarch GPU (M) — livrée (2026-12-02)

> Code : `three/raymarchMaterial.ts` (patch générique, paramétré par un préfixe GLSL — `blob` pour les metaballs, `sdf` pour les arbres — et une clé de champ qui seule déclenche la recompilation), `three/sdfRaymarch.ts` (programme déroulé en GLSL, valeurs en texture de 6 texels par enregistrement, sphere tracing, normales par tétraèdre). `metaballsRaymarch.ts` délègue au module générique, son test est inchangé. Param `display` sur SDF Shape et SDF CSG : `mesh` par défaut (scènes sauvegardées), `raymarch` pour les nodes créés dans l'éditeur ; le raymarch ne sert que si la sortie n'est pas branchée. En raymarch, SDF CSG dessine avec une copie du matériau de A. Tests : `three/sdfRaymarch.test.ts`, section « raymarched display » de `nodes/sdfTreeNodes.test.ts`. La démo SDF Sculpt est raymarchée.
>
> Reste : `metaballs.ts` construit encore sa boîte englobante à la main (`writeProxyBox` pourrait la remplacer). Pas encore de mesure de perf GPU ; plafond de 256 enregistrements (128 formes) avant repli sur le mesh.

- Extraction de `three/raymarchMaterial.ts` depuis `metaballsRaymarch.ts`, metaballs portés dessus sans changement visible.
- Générateur GLSL depuis le bytecode, texture de valeurs, clé de programme = `topologyKey`.
- Ombres portées et reçues, `gl_FragDepth`, intersection correcte avec le reste de la scène.
- **Tests** : `metaballsRaymarch.test.ts` inchangé et vert ; snapshot du GLSL généré pour 3 arbres types ; la clé de programme ne change pas quand seule une valeur change.

### Phase 3 — Maillage hors thread (M) — livrée (2026-12-02)

> Code : `offthread/sdfTreeMesh.ts` (job `sdfTree`) et son portage `wasm/kernels/src/sdf_tree.rs`, identiques au bit près (test de parité dans `offthread/sdfTreeMesh.test.ts`). Surface Nets en briques de 8³ ; élagage à deux niveaux (super-briques de 4³ briques, puis briques) par la borne de Lipschitz ; en plus, le programme est **spécialisé par région** : à un combine dont le poids de blend vaut 0 ou 1 partout dans la région, le côté inutile et tout son sous-arbre sont retirés. Pour que ce retrait soit exact, le smin est écrit `x·h + y·(1−h) − k·h·(1−h)` (identique en valeur, exact aux bornes). Les sommets sont projetés sur la surface exacte (un pas de Newton gardé dans la cellule) ; normales = gradient au sommet, couleurs = couleur blendée. `SDF Shape` / `SDF CSG` passent par `requestJob` : le mesh précédent reste affiché tant que le nouveau calcule (« Meshing… » dans le statut), rien n'est maillé en mode raymarch, capture d'export synchrone. `applyMesh` des metaballs est devenu `offthread/meshBuffersGeometry.ts`, partagé.
>
> Écarts au plan : le paramètre **Relax Iterations disparaît** (la projection sur la surface le remplace ; une valeur sauvegardée est ignorée) ; « Preview Resolution » devient « Mesh Resolution », plafond 512. Le garde-fou est un plafond de sommets (2 M) plutôt qu'un nombre de briques. Le bench est `offthread/sdfTreeMesh.bench.test.ts` (`TSUJI_KERNEL_BENCH=1`, comme celui des blobs), pas `npm run stress`.
>
> **Mesures** (M-series, Node, médiane) — union lissée de N primitives aléatoires :
>
> | formes | rés. | sommets | briques échantillonnées | enregistrements / brique | JS | WASM |
> |---|---|---|---|---|---|---|
> | 5 | 64 | 5 488 | 129 / 486 | 4,4 / 9 | 34 ms | 7 ms |
> | 5 | 128 | 21 726 | 452 / 2 720 | 2,3 / 9 | 82 ms | 17 ms |
> | 20 | 128 | 59 263 | 1 212 / 3 825 | 10,7 / 39 | 763 ms | 158 ms |
> | 20 | 256 | 237 078 | 5 061 / 26 796 | 6,1 / 39 | 1,9 s | 396 ms |
> | 20 | 512 | 949 019 | 20 483 / 211 120 | 4,4 / 39 | 5,9 s | 1,2 s |
>
> **La cible de 50 ms à 256³ pour 20 primitives n'est pas tenue** (≈ 400 ms en WASM, contre 2,2 s avant la spécialisation par région). Le coût restant est brut : ~6 M évaluations à 3–4 primitives chacune. Pistes si le besoin se confirme : SIMD sur 4 échantillons, découpage d'un job en plusieurs lanes du pool, normales tirées des échantillons au lieu d'un second gradient. En pratique le calcul est hors thread et le raymarch couvre l'édition interactive. Le premier maillage d'un node (aucun résultat encore) tourne en JS sur le thread principal, comme pour les metaballs : ~30 ms pour 5 formes à 64.

- Job `sdfTree` (JS) avec élagage par briques ; branché via `requestJob`.
- Portage Rust dans `wasm/kernels` + test de parité JS/Rust (comme `surfaceNets.test.ts`).
- Plafond relevé : résolution 512 sur l'axe long, garde-fou sur le nombre de briques actives.
- **Bench** : entrée dans `npm run stress` ; cible < 50 ms pour 20 primitives à 256³ dans le worker.

### Phase 4 — Stack et UX (M) — livrée (2026-12-02)

> Code : `nodes/sdfStack.ts` (`volume/sdf-stack` : modèle de calques en JSON — forme, op, blend, dimensions, couleur/paint, location, rotation, visible —, `active`, `solo`, pliage gauche → droite en un `SdfTree`, éditions de liste pures), `windows/SdfLayersEditor.tsx` (nouveau kind de champ `sdf_layers` : liste avec op/couleur/solo/visibilité, ajout par forme, monter/descendre/dupliquer/supprimer, détail du calque actif). Chaque édition est un seul patch, donc un seul undo.
>
> - **Gizmo par calque** : l'origine de chaque calque est un `paramHandle` (drag = déplacer, mode rotation = tourner) ; un drag rend le calque actif. Le gizmo objet du node déplace toute la pile.
> - **Picking analytique** : nouveau hook générique `NodeDefinition.pickParams(ray, object, params)`, appelé par le viewport au clic. Le stack fait un sphere tracing CPU dans son repère et active le calque dont la surface passe le plus près du point touché (une surface creusée appartient au calque qui creuse).
> - **Fantôme** : le calque actif est dessiné en fil de fer (à travers la surface) quand il ne se voit pas seul — creuse, intersecte, ou caché. `LineSegments`, donc exclu de Freeze ; seulement si la sortie n'est pas branchée.
> - **Couleurs `Cd`** : `importBufferGeometry` lit l'attribut `color` en couleurs de coin (`faceColors`, l'attribut `Cd`). Les couleurs des arbres SDF, des metaballs et des copies gelées survivent donc aux nodes PolyMesh en aval.
> - **Freeze** garde les couleurs telles qu'affichées (couleur de sommet × couleur du matériau) dans un nouveau param `colors` de Frozen Geometry.
>
> Écarts : pas de badge « temps de march moyen » (le statut donne calques / formes / grille) ; pas de poignée d'échelle par calque (les dimensions se règlent dans le panneau) ; le premier calque non-union est ignoré (rien à creuser), sauf en solo.

- Node `sdf-stack` avec éditeur de calques dans le panneau (ajout, ordre, visibilité, solo).
- Picking analytique, gizmo par calque, fantômes.
- Couleurs de vertex propagées comme attribut `Cd` (cohérent avec les attributs du plan paramétrique).

### Phase 5 — Domaines et feuilles grille (M) — livrée (2026-12-02)

> Code : `mesh/sdfTree.ts` (nœuds `domain` et `grid`, programme `PUSH`/`POP`/`GRID`, interpréteur unique `SdfMachine`), `offthread/sdfTreeMesh.ts` + `wasm/kernels/src/sdf_tree.rs` (parité bit à bit, bruit et sin/cos compris), `three/sdfRaymarch.ts` (GLSL des plis, bruit GLSL, grilles en textures 3D half-float), `nodes/sdfDomainNodes.ts` (`volume/sdf-mirror`, `-repeat`, `-twist`, `-bend`, `-shell`, `-displace`). Démo « SDF Domains (twist, repeat, shell…) ».
>
> - **Repère** : un domaine porte sa matrice (domaine → parent) et son enfant est exprimé *dans* son repère, blends compris. Déplacer l'effet ne bouge pas les formes, et `transformSdfTree` ne touche qu'à la matrice du domaine. Les nodes placent l'effet dans le repère de l'entrée (centre, axe).
> - **Programme** : `PUSH` sauve le point (pile par niveau d'imbrication), le passe dans le repère du domaine et le plie ; `POP` applique la partie distance (shell, displace), multiplie par `échelle / L` et restaure le point. Aucun branchement dans le GLSL : la forme du programme (types de domaines, nombre de grilles) est dans `topologyKey`, les valeurs dans la texture.
> - **Lipschitz** : au lieu d'un facteur de pas au raymarch et d'une marge à l'élagage, chaque domaine **divise sa distance par sa constante** (displace : pente du bruit ; twist / bend : rayon maximal × taux). Le champ reste une borne de distance, donc raymarch, élagage par briques et pick restent inchangés. Twist et bend étirent sans limite loin de leur axe : au-delà d'une **boîte garde** (boîte du domaine + 10 % de marge), le champ devient la distance à cette boîte. C'est une borne inférieure exacte, mais le champ saute à la frontière : le mesher ne spécialise donc jamais autour d'eux.
> - **Feuille grille** : `SdfGrid` placé (trilinéaire ; hors de la boîte, distance à la boîte + échantillon du bord), jusqu'à 4 par arbre raymarché (au-delà : mesh). SDF CSG et les domaines prennent une grille en entrée (Mesh to SDF…) : **un mesh importé se fond avec des primitives analytiques**. En B, la feuille prend la couleur du matériau du mesh ; en A, non (le matériau de A teinte déjà le résultat).
> - **Mirror** garde le côté où est l'enfant (choisi à la compilation) et peut lisser la couture ; **Repeat** n'a pas de centre : les copies se répartissent autour de l'origine de l'entrée (le repli coupe ce qui en est loin, limite classique de la répétition de domaine).
> - Les entrées d'angle (Twist, Bend) lisent le fil en degrés, comme toutes les entrées `value` d'angle (`angleUnits.test.ts`).
>
> Écarts : pas de répétition infinie (bornes infinies) ; twist / bend : un axe au choix + un centre, pas de rotation libre du repère ; displace : bruit de valeur `valueNoise3` (celui des pinceaux), pas `noiseSdf`.

- Mirror, repeat, twist, bend, shell, displace (bruit 3D partagé avec `noiseSdf`).
- Attention : twist/bend/displace cassent la borne Lipschitz → facteur de pas < 1 dans le raymarch et marge plus large dans l'élagage, calculés depuis les paramètres.
- Feuille `grid` (texture 3D) pour blender des meshes importés.

---

### Perf raymarch — gardes et normale en boucle — livrée (2026-12-08)

Constat (dessins de Strokes to SDF, ~80 cônes / 161 records, Chrome / Metal) :
la compilation + le premier dessin prenaient ~4,3 s à chaque changement de
topologie, et une frame plein écran ~530 ms. Des frames aussi longues ont
déclenché le watchdog GPU de macOS (contexte WebGL perdu).

- **Normale en boucle non déroulable** (`sdfTrace`) : `sdfMap`, le programme
  déroulé, n'est plus inliné que 3 fois au lieu de 6. Mesuré avec glslc -O
  (SPIR-V, proxy du coût de compilation) : 10 traits 11,4 s → 1,65 s,
  1,2 Mo → 0,66 Mo ; 2 traits 0,66 s → 0,25 s.
- **Gardes de combine** (`writeGuard` dans `sdfTree.ts`, `unrolled` dans
  `sdfRaymarch.ts`) : l'opérande droit d'une union / soustraction, s'il ne
  contient que des primitives exactes (pas d'ellipsoïde, pas d'intersect, pas
  de domaine ni de grille, ≥ 3 records), porte sa boîte et une marge
  (Σ blend / 4) dans des champs libres du record COMBINE. Hors de la boîte,
  le shader le remplace par la distance à la boîte quand c'est exact
  (b ≥ x + k ⇒ le combine rend x au bit près) ou, pour une union loin de tout
  (x > 2 % de la diagonale + 2 blends), par cette borne inférieure — le champ
  reste une borne, les impacts et normales près de la surface ne changent
  pas. Les gardes ne dépendent que de la topologie (pas de recompilation en
  drag). Le mailleur CPU / WASM ignore ces champs.
- Strokes to SDF découpe ses tubes en paquets de 4 cônes (mêmes records) pour
  que chaque paquet ait sa boîte.
- Travail par pixel compté sur CPU (mêmes rayons, mêmes règles) : dessin
  dense de 10 traits 1,9×, dessin réparti 4,7× (10 traits) à 6,1× (25 traits)
  de formes évaluées en moins ; +13 à 20 % de pas ; impacts identiques.
- Banc GPU réel : `src/shared/three/sdfRaymarchBench.ts` (console). Pas
  encore lancé sur les nouvelles versions : le WebGL du pane de dev était
  bloqué au moment des mesures.

## 5. Transverse

- **Performance** : bytecode et valeurs en `Float32Array` ; aucune allocation par échantillon dans l'interpréteur ; jamais `pure` pour ces nodes (cf. `docs/offthread-geometry.md`).
- **Limites GPU** : nombre de primitives par arbre plafonné (ex. 256) pour le raymarch ; au-delà, le node bascule en mode mesh et le dit dans son statut. Une BVH de boîtes par primitive (comme `MAX_CANDIDATES` des metaballs) est une optimisation de phase 4+, seulement si le bench le demande.
- **Compat** : aucun node existant ne change de `type` ni de paramètres ; les scènes phase 8 restent identiques.
- **Coût au repos (après la phase 5)** : une scène SDF immobile ne coûte plus que ce que coûte un mesh.
  - Les nodes SDF sont `pure` : une chaîne inchangée n'est plus évaluée à chaque frame (le retour d'un job ou la fin du délai de repos invalide le node, `nodeInvalidation.ts`).
  - Les nœuds internes d'une chaîne ne maillent rien : une entrée marquée `readsSdf` (SDF Combine, domaines) ne lit que l'arbre ; l'évaluateur en déduit `ctx.sdfOnlyOutputs` pour les nodes `sdfSource`. Un consommateur non-SDF (Subdivide, SDF to Mesh…) les fait mailler comme avant.
  - Raymarch pendant l'édition seulement : arbre inchangé depuis `SETTLE_MS` (400 ms) → maillage en tâche de fond (`requestJob(..., { defer })`, jamais en ligne), puis le mesh remplace le raymarch, ombres comprises. Toute édition repasse au raymarch.
  - SDF Combine en mesh garde le matériau de A, mais en copie avec `vertexColors` corrigé quand celui de A ne correspond pas (A interne ne maille plus).
- **Noms (après la phase 5)** : `volume/sdf-csg` s'affiche « SDF Combine » (le type ne change pas). L'ancien `volume/combine` (booléen sur grilles) devient « SDF Grid Combine (legacy) », caché de la palette et de la recherche mais toujours chargé : SDF Combine prend les mêmes grilles en feuilles et les blende exactement. Seul cas qu'il couvrait encore : plus de 4 grilles dans un arbre raymarché.
- **Docs** : section « Arbres SDF » dans `NODE_AUTHORING.md` (lire/écrire un `sdfTree`, ajouter une primitive : formule GLSL + JS + Rust + test).
- **Démo** : une scène « sculpture par primitives » dans la catégorie Parametric Modeling (personnage stylisé à blends lisses, couleurs mélangées).

---

## 6. Questions ouvertes

1. **`sdf-stack` dès la phase 1 ou en phase 4 ?** Le stack est ce qui donne le ressenti MagicaCSG ; la chaîne est plus simple à livrer et tester. Proposition : chaîne d'abord, stack en phase 4.
2. **Smooth-min** : polynomial quadratique (IQ classique, bon marché) ou cubique / circulaire (blend plus régulier, coût un peu plus haut) ? Proposition : quadratique, avec un enum ajoutable plus tard.
3. **Arêtes vives à l'export** : Surface Nets arrondit à ~1 voxel. Ajouter un mode Dual Contouring (QEF par cellule, gradient analytique disponible) en phase 3, ou laisser le Voxel Size régler la question ? Proposition : reporter, mesurer d'abord.
4. **Affichage par défaut** : raymarch (exact, instantané) ou mesh (compatible avec tout l'aval) ? Proposition : raymarch tant que la sortie n'est pas branchée, mesh dès qu'elle l'est — la règle déjà en place pour les metaballs.
