# Plan — Strokes → SDF : modeler en dessinant (façon ClayPencil)

Statut : proposition, à valider (décisions ouvertes en §7).
Références : ClayPencil (Blender Lab, Daniel Martínez Lara) pour l'usage —
traits Grease Pencil lus par Geometry Nodes, modes Tube / Fill / Loft,
rôle du trait par matériau, booléens + remesh, animation image par image
sans rig ; Igarashi et al. 1999, « Teddy », pour le gonflement d'un contour
(variante §2.3) ; Inigo Quilez (polygon SDF, opExtrusion) pour les formules.

---

## 0. Constat

Tsuji a déjà presque toutes les briques, mais rien ne relie les traits au SDF.

| Brique | Où | Ce qu'elle apporte | Ce qui manque |
|---|---|---|---|
| Grease Pencil | `nodes/greasePencil.ts`, `three/greasePencilDrawing.ts` | `StrokePoint` 3D avec `pressure`, normale, tilt ; `KeyframeDrawing` par frame, onion skin ; lisseur, stabilisateur, courbe de pression ; `closed` / `fill` par trait | Ni calque ni rôle par trait ; la sortie `curves` (CatmullRom) perd la pression |
| Lasso de traits | `three/strokeLasso.ts` | Sélection, translation, Carver | Pas de brosse Grab / Push sur les points |
| Placement | `projectScreenToDrawingPlane` | Plan face caméra passant par l'origine du nœud, ou sol (2D) | Pas de curseur 3D, pas de projection sur surface (seul Paint On Geometry le fait, sur mesh, offset figé à 0.003), pas d'accroche aux extrémités |
| Arbre SDF | `mesh/sdfTree.ts`, `three/sdfRaymarch.ts` | `roundCone`, union / subtract / intersect lisses, feuilles `grid`, couleur par primitive (`null` = creuse sans peindre), raymarch exact, maillage hors thread | Aucun nœud ne fabrique un arbre à partir de traits |
| Skin Graph | `nodes/skinGraph.ts` | `skinGraphTree` : os → `roundCone` à deux rayons + union lisse ; `skinGraphRig` publie un rig | Prend un squelette, pas un trait |

**Limite GPU à respecter :** `MAX_RAYMARCH_RECORDS = 256` et
`MAX_RAYMARCH_GRIDS = 4` (`sdfRaymarch.ts:42`). Une primitive coûte environ
2 records (shape + combine). Un trait brut de 200 points dépasse à lui seul.
Au-delà de la limite, `uploadSdfTree` renvoie null et on retombe sur le mesh,
qui marche mais n'est plus du temps réel.

**Le chaînon manquant : un nœud qui lit les traits (pression comprise) et
sort un arbre SDF.** Tout le reste existe déjà en aval : combinaison, domaines,
maillage, export, Skin.

**Objectif :** dessiner un trait et voir aussitôt un volume d'argile raymarché.
Les traits « creuser » font des orbites, une bouche. Redessiner à la frame
suivante donne l'animation. Le résultat reste branchable sur tout le graphe SDF.

---

## 1. Décisions d'architecture (à valider)

### D1 — Un nouveau nœud `volume/strokes-to-sdf`, en aval du Grease Pencil
Entrée : la `geometry` d'un nœud Grease Pencil. Sortie : `geometry` SDF
(`userData.sdfTree`, comme les autres nœuds SDF) + `matrix`.

Pourquoi pas un mode dans le nœud Grease Pencil lui-même : celui-ci fait déjà
1100 lignes de rendu de traits. Un nœud séparé garde la conversion pure et
testable, et c'est exactement le schéma de ClayPencil (un modifier Geometry
Nodes posé sur l'objet GP).

**Transport :** le nœud Grease Pencil ajoute `userData.greaseStrokes`
(les `GreaseStroke[]` de la frame courante, dans le repère du nœud) sur son
groupe de sortie. Même convention que `sdfTree` / `sdfGrid` : pas de nouveau
type de socket. La sortie `curves` ne change pas.

### D2 — Le rôle du trait est stocké sur le trait
On étend `GreaseStroke` (champs optionnels, les scènes existantes ne changent pas) :

```ts
interface GreaseStroke {
  // …existant
  clay?: {
    mode: "tube" | "fill";        // défaut : "fill" si closed/fill, sinon "tube"
    op: "add" | "subtract";       // subtract → couleur null (creuse sans peindre)
    depth?: number;               // Fill : épaisseur relative (1 = aussi épais que large)
  };
}
```

Le nœud GP gagne un réglage de brosse « Clay Role » (Add / Subtract, Tube / Fill)
appliqué aux nouveaux traits. On n'imite ni les matériaux ni les calques de
Blender : c'est une propriété du trait, modifiable ensuite au lasso.

### D3 — Ordre = ordre de dessin
L'arbre est un pli gauche, dans l'ordre des traits :
`acc = union(acc, s)` ou `subtract(acc, s)`. Un trait « creuser » creuse ce
qui a été dessiné **avant** lui, comme dans un vrai modelage. Un paramètre
`blend` global (union lisse) et un `carveBlend` séparé pour les creux.

### D4 — Budget de records, simplification obligatoire
Chaque trait Tube est simplifié avant conversion (Ramer–Douglas–Peucker sur
(position, rayon), avec une tolérance proportionnelle au rayon local). Un
allocateur global répartit les 256 records entre les traits au prorata de
leur longueur. Si ça ne tient toujours pas, le statut du nœud le dit et on
passe en mode mesh (le comportement existant de `sdfTreeNodes`).

### D5 — Fill par feuille `grid` (v1)
Un contour fermé n'entre pas dans un record de 24 floats (nombre de sommets
variable). On le rasterise donc en `SdfGridNode` (§2.2). Tous les Fill de même
`op` consécutifs partagent **une** grille, pour rester sous `MAX_RAYMARCH_GRIDS = 4`.

---

## 2. Algorithmes

### 2.1 Tube
1. Rayon par point : `r = width × pressure × échelle` (même courbe de
   pression que le rendu GP, `pressureCurve`, `pressureMin/Max`).
2. Rééchantillonnage à pas constant, puis RDP (D4).
3. Chaque segment devient `roundCone(r_i, r_{i+1})`, avec la fonction `boneShape`
   de `skinGraph.ts` (à exporter et partager, pas à copier).
4. Segments d'un même trait : union **dure** (blend 0), car ils se touchent
   déjà de façon tangente ; le blend lisse ne s'applique qu'entre traits.
   Ça évite les bourrelets aux coudes.
5. Couleur : `stroke.color` en RGB linéaire ; `null` si `op = subtract`.

### 2.2 Fill (grille)
1. Plan du contour : plan moyen des points (même base U/V que le remplissage
   existant, `greasePencil.ts:187`), normale N.
2. SDF 2D signée du polygone `d2(u,v)` sur une grille, trous (`holes`) compris.
3. Gonflement en oreiller : hauteur `h(u,v) = depth × R × sqrt(1 − (1 + d2/R)²)`
   pour `d2 < 0`, où R est le rayon inscrit max. 3D :
   `d = max(d2, |w| − h(u,v))`, corrigé de la pente (division par la borne de
   Lipschitz) pour que le raymarch ne traverse pas la surface.
4. Résolution adaptée à l'emprise (64–96 dans le plan, 32 en épaisseur),
   cache par signature du trait. Seuls les traits modifiés sont rebakés.

### 2.3 Variante Fill « Teddy » (option, §7.2) — livrée (2026-12-13)

> Réglage **Fill Method** du nœud Strokes to SDF : Pillow (grille, par défaut) ou Teddy. Teddy : la distance 2D signée du contour (la même que le Fill, 48 cellules sur le grand côté) ; l'intérieur aminci en squelette d'un pixel (Zhang-Suen) ; élagage des branches dont toutes les boules tiennent dans 1,5 × la boule de leur jonction (coins, bosses) ; découpage en chaînes de nœud à nœud ; suppression des moignons de jonction déjà couverts ; chaque point de l'axe porte une boule de rayon égal à sa distance au bord, et chaque chaîne devient des cônes arrondis comme un tube (simplifiés à la même tolérance). Résultat : disque → sphère exacte, rectangle → gélule, L → deux bras. Pas de grille, donc pas de limite de 4 en raymarch ni de rebake ; section toujours ronde (Fill Depth ne s'applique pas) ; détails fins du contour arrondis. Code : `mesh/strokeTeddy.ts` (le plan et la distance 2D sortis de `strokeFill.ts` en `outlineField`).

Axe médian du contour → chaîne de `roundCone` dont le rayon est la distance
inscrite. Avantages : zéro grille, analytique, et cela donne aussi un
squelette (§5). Inconvénients : section toujours ronde, donc `depth ≠ 1`
impossible sans scale non uniforme. Les détails fins du contour s'arrondissent.

### 2.4 Animation
L'arbre est reconstruit par frame à partir de la `KeyframeDrawing` courante.
Cache par `sdfTreeSignature` (`sdfTree.ts:643`) : une frame tenue ne recompile
rien. Il n'y a pas d'interpolation entre keyframes aujourd'hui (rien trouvé
dans le code GP). C'est la phase 5.

---

## 3. Placement des traits (côté dessin)

ClayPencil vit ou meurt par le placement. Tsuji n'a aujourd'hui qu'un plan
face caméra passant par l'origine du nœud.

| Mode | Comportement | Base existante |
|---|---|---|
| **Origin** (actuel) | Plan face caméra par l'origine du nœud | `projectScreenToDrawingPlane` |
| **Cursor** | Plan face caméra par un curseur 3D ; `Shift + clic droit` pose le curseur sur la surface sous la souris | Nouveau : curseur 3D par nœud (pas global à ce stade) |
| **Surface** | Chaque point projeté sur la surface SDF visible, + `offset` le long de la normale | Sphere tracing CPU via `sdfEvaluator` (`sdfTree.ts:993`) ; normale = gradient |
| **Stroke snap** | Le trait démarre sur l'extrémité du trait le plus proche (rayon écran) | Nouveau, utilise le projecteur de `strokeLasso.ts` |

Le mode Surface vise le SDF en aval (le résultat du nœud Strokes → SDF, pas
le mesh). On sphere-trace donc l'arbre sur CPU. Pour 256 records, c'est
quelques µs par rayon, rien à optimiser.

---

## 4. UX

- Nœud Strokes → SDF : `blend`, `carveBlend`, `radiusScale`, `fillDepth`,
  `quality` (tolérance RDP), et `display` repris de SDF Combine.
- Statut : « 142 / 256 records · 2 / 4 grilles », en ⚠ au-delà du budget.
- Brosse GP : Clay Role (Add / Subtract × Tube / Fill), et Placement (§3).
- Brosse **Grab** sur les points de traits (rayon + falloff), le geste
  « tirer le nez vers l'avant » de ClayPencil. Le SDF se recalcule pendant le
  drag grâce au cache par trait.
- Démo `demo_claypencil.tsuji` : un personnage en ~10 traits avec orbites
  creusées, animé sur 3 keyframes.

---

## 5. Pont vers le rig (optionnel) — livré (2026-12-13)

> Module `mesh/strokeRig.ts` : un tube devient une chaîne d'articulations (simplifiée à 2 × le rayon, 5 au plus) ; un Fill, ou une suite de Loft, une seule articulation à son centre ; un trait Carve, ou trop court pour plier (moins de 3 rayons : un point, un reflet), aucune. Accroche : une chaîne dont une extrémité touche une forme dessinée avant (à 1,5 rayon près ; pour un Fill, distance réelle à son contour dans son plan, moins son épaisseur) en dépend, retournée si elle a été dessinée vers elle ; un Fill qui touche une forme (une tête sur un corps) en dépend aussi. Le nœud Strokes to SDF publie ce squelette au repos sur une sortie **Rig** (matrice identité : un Skin en espace Rig place l'argile par sa propre matrice). Le bouton **Make Skeleton** crée un Skeleton en mode Pose (les articulations, la matrice du Grease Pencil câblée) et un Skin en `Bind Space = World` (en espace Rig, la matrice du Grease Pencil s'appliquait deux fois : échelle au carré). La déformation ne vaut que pour l'affichage mesh. Code : `mesh/strokeRig.ts`, `nodes/strokesMakeSkeleton.ts`, action dans `App.tsx`.


L'atout propre à tsuji : un trait Tube est déjà une chaîne de joints avec
rayons. Une sortie `rig` peut publier ces chaînes (accroche Stroke snap
= parent) via `skinGraphRig`. On aurait alors les deux philosophies : redessiner
image par image (ClayPencil) ou déformer avec des os (Skin). On ne le fait
qu'après les phases 1–3, et seulement si le besoin se confirme.

---

## 6. Phases

### Phase 1 — Tube + creuser (S) — livrée (2026-12-08)

> Écarts au plan : `clay` ne porte que `op` (le `mode` Tube / Fill arrive avec la phase 3) ; pas d'allocateur au prorata, la tolérance RDP est relâchée globalement (× 1.6, 12 tours max) jusqu'à tenir dans 256 records ; les traits consécutifs de même rôle partagent un seul nœud `op` (arbre peu profond, `isSdfTree` coupe à 64 niveaux). Démo `demo_claypencil.tsuji` avancée ici (2 keyframes) pour vérifier dans l'app. Code : `mesh/strokeSdf.ts`, `mesh/sdfBones.ts` (sorti de `skinGraph.ts`), `nodes/strokesToSdf.ts`.

`userData.greaseStrokes`, champ `clay` sur `GreaseStroke`, nœud
`volume/strokes-to-sdf` avec Tube seulement, `boneShape` partagé, RDP +
allocateur, ordre de dessin + subtract. Tests : rayon = pression, budget
respecté, subtract creuse sans colorer, signature stable entre frames identiques.

### Phase 2 — Placement (M) — livrée (2026-12-09)

> Écarts au plan : pas de mode Stroke snap séparé ; l'ancrage au point de départ réunit tout. Paramètres du Grease Pencil (groupe Placement) : `Placement` (Auto par défaut, 3D Cursor, On Surface, Node Origin), `Drawing Plane` (View, Front, Side, Top), `Surface Offset` (0,02), `drawCursor` (espace du dessin). Au clic, le stylo et les formes (polyligne : son premier sommet) choisissent un ancrage : d'abord l'extrémité d'un trait ouvert à moins de 14 px (un bras part du bout de l'épaule, dans le tube, pas sur la peau du Clay), sinon la surface visée (+ offset), sinon le curseur 3D. Tout le trait va sur le plan passant par cet ancrage. On Surface pose en plus chaque point sur la surface, et le plan ne rattrape que les points qui la ratent. Surfaces : les objets affichés qui portent un `userData.sdfTree` sont sphere-tracés sur CPU (leur mesh peut n'être qu'une boîte de raymarch), les autres meshes sont raycastés, et le dessin lui-même est exclu. Shift + clic droit pose le curseur sur le point de trait sous la souris, sinon sur la surface, sinon le garde à sa profondeur. Une mire orange le montre. Les gommes, la teinte, le Fill, le lasso et le Grab restent sur le plan de repos (passant par le curseur). Un ancien fichier passe en Auto, ce qui équivaut à l'ancienne projection tant que rien n'est visé. Code : `three/strokePlacement.ts`.

Curseur 3D, projection Surface sur SDF (sphere trace CPU + offset), Stroke
snap. Tests purs sur `projectScreenToSdf` (rayon qui touche / rate, offset).

### Phase 3 — Fill (M) — livrée (2026-12-08)

> Écarts au plan : pas d'oreiller `h(u,v)` combiné par `max` (pente infinie au bord) mais `f = (√((R + d₂)² + (w/λ)²) − R) / max(1, 1/λ)` : sphère exacte pour un disque à λ = 1, bord rond quelle que soit la forme, 1-Lipschitz (× 1,1 de marge pour l'interpolation trilinéaire). d₂ est lissé (flou boîte, rayon 0,15 R) pour arrondir l'arête du dos ; R est pris sur d₂ brut pour ne pas abaisser le sommet. Une grille par Fill (64 cellules sur le grand côté), cachée par trait — pas de regroupement par `op` : au-delà de 4 Fill, le raymarch n'est plus possible et le statut le dit (le mode Mesh, par défaut, n'a pas de limite). `clay.mode` absent = Fill si le trait est `closed` ou `fill`. Code : `mesh/strokeFill.ts`.

Polygone → grille d'oreiller, regroupement par `op`, cache par trait.
Tests : volume d'un disque ≈ ellipsoïde attendu, trous respectés, ≤ 4 grilles.

### Phase 4 — Grab et démo (S) — livrée (2026-12-09)

> Outil **Grab** (icône main) du Grease Pencil : au clic, chaque point (contour et trous) dans un rayon écran (`grabRadius`, 80 px, `[` / `]`) prend un poids `(1 − t²)²` ; le drag le déplace de poids × déplacement, dans le plan face caméra passant par le centre pondéré des points saisis (le trait peut donc sortir de son plan de dessin). Le drag repart toujours des frames du clic (pas de dérive), et les traits non touchés gardent leur identité, donc le cache Fill ne rebake que ce qui bouge. Rôle Clay au lasso : une barre « Clay · Add / Carve · Auto / Tube / Fill » apparaît sur une sélection lasso. Démo : 12 traits (orbites creusées + pupilles, jambes), 3 keyframes (0, 12, 24). Code : `three/strokeGrab.ts`.

Brosse Grab sur points GP, réglage Clay Role au lasso, démo.

### Phase 5 — Interpolation de keyframes (M) — livrée (2026-12-09)

> Paramètre `Interpolate Keyframes` du Grease Pencil (off par défaut : rien ne change pour les fichiers existants) et `Interpolation` (Linear / Ease in-out). Entre deux keyframes de même nombre de traits, le trait i devient le trait i : points (rééchantillonnés à la longueur d'arc si leurs nombres diffèrent), pression, normales, inclinaison, largeur, couleur, trous de même nombre, `clay.depth`. Le reste (id, brosse, fill, rôle Clay) vient de la keyframe d'avant. Deux keyframes qui ne s'apparient pas tiennent, comme avant. Résultat mémoïsé par (frames, frame, easing) pour que les caches en aval gardent leurs clés. Éditer sur une frame intermédiaire (dessin, gommes, teinte, Fill, lasso, Carver, Grab, rôle Clay, ⌫) pose d'abord l'intermédiaire affiché en keyframe (breakdown) ; le bouton « Insert keyframe » fait de même. Au passage : l'empreinte de cache du nœud GP ignorait les positions des points, donc un déplacement (lasso, Grab) ne redessinait pas les rubans ; elle les inclut. La démo Clay Pencil interpole (Ease). Code : `nodes/greasePencilInbetween.ts`.

Inbetween entre deux dessins ayant le même nombre de traits (appariement par
ordre, rééchantillonnage au même nombre de points). C'est utile au GP en
général, pas seulement ici.

### Phase 6 — Loft (M) — livrée (2026-12-09)

> Mode `loft` de `clay.mode` (jamais automatique ; Clay Shape « Loft » pour les nouveaux traits, bouton « Loft » de la barre Clay au lasso). Les traits Loft **consécutifs** et de même rôle (Add / Carve) forment une peau passant par eux dans l'ordre du dessin ; un Loft isolé redevient un tube. Anneaux (traits fermés ou remplis) → solide fermé par deux couvercles en éventail autour du centre de chaque anneau d'extrémité ; traits ouverts → feuille épaissie par le rayon moyen des traits (largeur × pression, comme un tube). Chaque section est rééchantillonnée au même nombre de points (8–48, longueur d'arc) puis inversée si besoin, et pour les anneaux tournée, pour suivre la précédente sans vriller. La peau passe par `meshToSdf` (solid ou shell) en une grille par loft (voxel : 1/64 du grand côté, plus fin pour une feuille mince, jusqu'à 1/128), en cache par suite de traits identiques. Les grilles des Fill et des Loft partagent la limite de 4 du raymarch (statut). Coût : environ 50 ms par loft reconstruit, donc par frame interpolée (une frame tenue ne refait rien). Démo : un chapeau conique fait de 3 anneaux. Code : `mesh/strokeLoft.ts`.

### Plus tard
**Loft plus rapide — livré (2026-12-14).** Mesuré sur un chapeau de 3 anneaux de 48 points (grille 73³) : 175 ms par reconstruction, dont 60 ms de nombre d'enroulement pour ~3200 voxels « ambigus », en fait posés *sur* les couvercles (un anneau dessiné dans un plan de la grille met tout son disque sur une rangée de voxels ; distance 0, le signe est sans objet) : ils ne passent plus par l'enroulement. La bande de distance ne parcourt plus toute la boîte d'un triangle mais, rangée par rangée, la tranche où son plan est à moins de la bande ; bande de 2 voxels au lieu de 3 pour le Loft (la propagation fait le reste). Pendant la lecture (pas à l'export), les Loft sont construits en brouillon : résolution moitié (32 / 64 au lieu de 64 / 128), un huitième des voxels ; à l'arrêt, le nœud repasse en pleine résolution (clé du cache). Chapeau : 175 → ~70 ms, 20 ms en lecture ; feuille : 103 → ~75 ms, 19 ms en lecture. La « grille réutilisée entre frames interpolées » n'a pas été retenue : la forme change à chaque frame interpolée, mélanger deux grilles donne un fondu, pas un mouvement.

**Rig le long de l'axe Teddy — livré (2026-12-14).** Avec Fill Method Teddy, un Fill n'est plus un joint au centre mais un arbre sur son axe médian : les boules de l'axe en graphe (extrémités de chaînes recollées aux jonctions dans leur propre boule), racine à la boule la plus épaisse (parmi celles à 95 % du max, la plus centrale : le milieu d'une gélule), puis une chaîne par branche jusqu'à la jonction ou la pointe suivante, simplifiée comme un tube (tolérance 2, au plus 5 joints) ; une pointe qui reste dans la boule d'où elle part est ignorée. Disque → un joint ; gélule → racine au milieu et deux bras ; T → trois branches. Les traits posés dessus s'accrochent au joint d'axe le plus proche. Brouillon d'oiseau : 48 joints au lieu de 42, une racine, 32 ms. Code : `axisJoints` dans `mesh/strokeRig.ts` (l'axe vient du même cache que l'argile).

---

## 7. Risques et questions ouvertes

1. **Budget 256 records** : est-il suffisant pour un personnage ? Estimation :
   ~10 traits × ~10 segments = ~200 records. Ça tient, mais c'est juste. Si
   ça bloque : relever la limite (la texture grandit déjà, le coût est
   linéaire par pas de raymarch), ou une BVH de boîtes par trait (évoquée dans
   le plan SDF §5).
2. **Fill : grille (D5) ou Teddy (§2.3) ?** Proposition : grille en v1
   (fidèle au contour, épaisseur réglable). Teddy plus tard, s'il faut la
   sortie rig.
3. **Curseur 3D par nœud ou global à la scène ?** Proposition : par nœud
   d'abord. Un curseur global touche le Viewport entier, c'est un autre chantier.
4. **Unions dures dans un trait (2.1.4)** : à vérifier visuellement sur des
   coudes serrés. Si ça plisse, utiliser un petit blend proportionnel au rayon.
5. **Frame d'animation** : le nœud lit la frame courante du GP. Il faut
   vérifier que le nœud aval est bien réévalué au changement de frame sans
   recalcul inutile des frames tenues.
