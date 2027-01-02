# Tsuji comme moteur de jeu

Un jeu se fait avec les mêmes nodes que le reste : un terrain, des modèles, des formules, des fils. La catégorie **Game** ne contient que ce qui n'existe pas ailleurs : le joueur, l'eau, l'herbe, les personnages, l'histoire. L'exemple complet est **The Island** (`python3 tools/gen_island.py`).

Trois gestes : **poser, relier, raconter**.

## Commencer

Le bouton manette de la barre du haut, **New game**, ouvre un petit jeu qui marche déjà : une île du Pacifique, sable blanc et cocotiers, une maison sur pilotis, un ponton qui avance dans le lagon, un vacancier pour joueur, un pingouin à qui parler, une lanterne à allumer au bout du ponton, le soir qui tombe. Une musique des îles de 64 mesures y tourne, faite avec les nodes *Music* : un *Pattern* et une voix par instrument, et le pingouin danse sur la sortie *Beat* de *Music Out*. Le ponton et les rangées de cocotiers suivent des courbes : en tirer les points les allonge ou les déplace. Appuyer sur Play, puis tout changer. Il est écrit par `tools/gen_new_game.py`, dans `src/shared/graph/newGame.json` ; ses modèles sont décrits dans `tools/pacific/README.md`.

À la main, il suffit d'un **Player** : sans terrain, il marche sur un sol plat. Ajouter un **Terrain**, puis un **Living Sky**.

## Ce qu'il faut pour un jeu

| Pour | Node |
|---|---|
| Le terrain | **Terrain** : sculpté, peint par calques, creusé par des courbes |
| Le ciel, la lumière, le brouillard et le rendu de l'image | **Living Sky** (*Lighting*) : choisir une ambiance, tourner l'heure |
| Eau, lave, herbe | **Water Surface**, **River, Fall & Lava**, **Wild Grass & Flowers** |
| Arbres, rochers, fleurs par centaines | **Scatter on Surface**, puis **Instance on Points** ou **Instance Spawner** |
| Poser une chose sur un relief | **Snap to Surface** |
| Le joueur | **Player** : un groupe à ouvrir. Voir *Ouvrir le Player* |
| Savoir qui est où, et ce qu'on regarde | **Trigger Zone** |
| Une touche | **Keyboard**, avec un **Boolean** (« près du puits » et « E ») |
| Une poche, un score | **Counter** |
| Porter, accrocher | **Attach** |
| Un jeu ou un décor sur des cases | **Tile Board** |
| Des gens et des bêtes | **Person**, **Animals** |
| Effets | **Plume** (geyser, vapeur, fumée, lave, lucioles…), **Rain, Snow & Ash**, **Circling Birds** (*Particles*) |
| Une galerie sous la roche ou la glace | **Cave Tunnel** (*Modeling*) |
| Ce qui se dit et ce qui arrive | **Story** |

Quelques entrées se relient d'elles-mêmes : le sol, le ciel et le joueur pour l'eau, l'herbe et les bêtes. Elles ont une pastille en pointillés. Un fil tiré à la main gagne toujours : « celui-là, pas l'autre ». Le Player, lui, reçoit de vrais fils au moment où on le pose.

**Tout objet peut être le sol** : l'entrée *Ground* d'un node accepte un Terrain, un maillage sculpté, un modèle importé.

Une faute s'affiche **sur le node**, avec un badge rouge et le numéro de la ligne.

**Les objets** sont des modèles : glTF ou FBX importés, ou faits dans Tsuji. Ceux des démos viennent de trois endroits, décrits dans `tools/models/README.md` : générés (Tripo), taillés par un script Blender (`tools/models/pieces.py`), ou photographiés pour les matières (Poly Haven, CC0).

## Se servir de ce que Tsuji a déjà

| Relié à | Ce qu'on peut brancher |
|---|---|
| **River, Fall & Lava**, **Cave Tunnel** → *Path* | une courbe dessinée, au lieu de la liste de points |
| **Animals** → *Body* | un **Quadruped Motion**, ou un **Skin** lié à lui : il vit à la place du renard ; tout autre objet tourné vers +Z avance par petits bonds |
| **Player** → *Character* | n'importe quel personnage à squelette humain |
| **Player** → *Solid Things* | ce qui arrête le joueur et la caméra ; un **Merge** en réunit plusieurs |

## Peindre le terrain

**Terrain** se sculpte et se peint par calques (six au plus). Un Terrain neuf en a trois : *Grass, Rock, Path*.

- **Chaque calque se pose tout seul**, selon *Lays Itself* : partout, sur les pentes, au-dessus ou au-dessous d'une hauteur, ou seulement où l'on peint. Un calque recouvre ceux d'avant.
- **Le pinceau passe par-dessus.** Sous la vue 3D, choisir un calque, puis peindre. *Relief* rend le pinceau à la sculpture. Gomme ou Alt : rendre l'endroit aux règles. Une colline sculptée plus tard reçoit donc sa roche partout où rien n'est peint.
- **Une texture par calque**, à brancher sur son entrée ; sa couleur la teinte. Sans texture, la couleur seule. *Texture Repeats Every* est en mètres.
- **Un masque par calque**, en sortie : blanc où le calque est là. C'est lui qui relie le terrain au reste.

| Masque relié à | Effet |
|---|---|
| **Grass Field** → *Density Map*, avec le terrain dans *Ground* | l'herbe pousse sur ce calque, s'arrête au chemin |
| **Scatter on Surface** → *Mask*, avec le terrain dans *Surface* | arbres, pierres, fleurs : semés là seulement. *Only Where* ajoute écart, pente, hauteur |
| toute entrée de texture | un mélange, un matériau |

Exemple complet : la démo **The Island** (`python3 tools/gen_island.py`), dont l'herbe, les fleurs et les pierres poussent chacune sur un calque.

À savoir : les masques suivent la position et la taille du terrain, pas sa rotation.

**Chemins et rivières** : relier une courbe (**Curve from Points**) à *Curve 1* du **Terrain**. Une prise de plus apparaît à chaque branchement, jusqu'à six ; une prise accepte aussi une liste de courbes. Chacune a son groupe de réglages :

| *What It Does* | Effet |
|---|---|
| Levels a Path | aplanit d'un bord à l'autre et adoucit les bosses ; le chemin monte et descend avec le relief |
| Digs a River Bed | creuse un lit arrondi. *Always Downhill* : jamais de remontée depuis le premier point, le lit traverse une crête s'il le faut |
| Brings the Ground to Its Height | le sol monte ou descend jusqu'à la courbe : digue, rampe |

- *Lays a Layer* pose un calque le long de la courbe. Son masque suit : l'herbe s'arrête au chemin sans rien peindre. La peinture passe par-dessus.
- Le relief n'est pas remplacé : sculpter une colline sous un chemin, et le chemin la gravit. Déplacer un point de la courbe recreuse aussitôt.
- L'ordre des prises compte : la rivière avant le chemin, et le chemin la passe à gué.
- La sortie *Curve 1, on the Ground* rend la courbe posée au sol, à la hauteur des berges, pour y mettre de l'eau, des bornes ou une voiture.
- **L'eau** : **River, Fall & Lava**, avec cette sortie dans *Path*. *Height above the Bed* part du fond : pour un lit de 1,6 m, 1,1 laisse 50 cm de berge.
- Une courbe plus étroite que deux cellules du terrain se devine à peine : pour un sentier de 2 m, il faut des cellules de 1 m (256 cellules pour 256 m).

**Rendre solide ce qui est semé** : relier la sortie d'**Instance on Points** à *Solid Things* du Player ; pour plusieurs semis, passer par un **Merge**. Le joueur contourne les copies, la caméra se rapproche plutôt que de passer au travers. Les copies *GPU Instancing* (Array, Spawner) marchent aussi, chacune à sa place. Le feuillage du node **Tree** reste mou : seul son tronc arrête. Pour coucher les copies sur la pente (galets, bois flotté), relier aussi *Normals* du semis à *Normals / Ups*. Pour des arbres dont seul le tronc compte, semer le tronc à part, avec les mêmes points et les mêmes réglages, et ne relier que lui.

**Poser une chose sur un relief** : **Snap to Surface** (*Transform*), avec la chose dans *Object* et n'importe quel objet dans *Surface* : un terrain, une table, une boule, des copies. Déplacer la chose la fait glisser sur la surface. Elle y repose par son point le plus bas, ou par son origine.

| *Goes* | Pour |
|---|---|
| Down, onto the Highest Surface | un relief : la hauteur de départ ne compte pas |
| Down from Where It Is | l'intérieur d'une maison, le dessous d'un pont |
| To the Nearest Point | un mur, une boule |
| Along a Direction | un plafond, une projection de côté |

- *Leans with the Surface* : 1, couchée sur la pente ; 0, droite (une maison, un arbre).
- Sans objet, relier un point, une matrice ou une liste de points à *Place*. Pour une foule : *Points* et *Normals* vers les mêmes prises d'**Instance on Points** (*Points*, *Normals / Ups*).
- Hors de la surface, la chose reste où elle était et *On the Surface* vaut 0.

**Une mer autour d'un terrain** : **Water Surface**, avec le terrain dans *Ground*, la sortie *Atmosphere* du ciel et la position du joueur dans *Viewer*. Elle connaît le fond : claire au bord, sombre au large, écume qui remonte la plage, reflets du ciel à l'heure qu'il est. *Waves Run up the Beach* règle le ressac, en mètres de hauteur : les vagues montent et se retirent, le sable mouillé fonce et brille, l'écume reste en dentelle. À 0, le bord ne bouge pas ; c'est le cas des projets faits avant ce réglage. Le Player s'arrête de lui-même quand il a 55 cm d'eau (*Will Not Walk Below Ground Y*, dans Capsule Controller).

**De l'herbe qui s'écarte au passage** : **Wild Grass & Flowers**, reliée de la même façon, avec la position du joueur dans *Centre*. *Grass Map* et *Flower Map* reçoivent chacune le masque d'un calque : l'herbe et les fleurs poussent où il est blanc.

Exemple : la démo **The Island** (`python3 tools/gen_island.py`), où tout ce qui pousse suit les masques, et où **Snap to Surface** pose la baleine, la maison et l'épave.

**Une quête par des fils**, dans la même démo :

```
Trigger Zone (lentille) + touche E → Counter (la poche) ─► visible de la lentille, entrée « lens » de la Story
Trigger Zone (phare) + touche E ─► entrée « press_light » de la Story
sortie « lit » de la Story ─► lampe, lumière, faisceaux        sortie « evening » ─► heure du ciel
```

**Ce qui bouge quand on ne le regarde pas**, toujours dans *The Island* :

```
Player (Camera Matrix) ─► Trigger Zone (cône, 135°) ◄─ position du troll
Inside ─► Expression  1 - vu  ─► × direction du joueur × vitesse ─► Integrate Vector ─► Snap to Surface ─► troll
```

Vu, sa vitesse vaut 0 et *Integrate Vector* garde la place. Un second **Integrate** garde l'orientation de la même façon. Le cône est plus large que l'image, pour que rien ne bouge au bord. Garder la distance d'arrêt plus grande que celle de la caméra (ici 8 m pour 5 m), sinon la chose vient se coller à l'objectif.

La Story dit une chose à la fois : une touche pressée pendant qu'elle parle est entendue, et sa scène vient après.

## Deux petits jeux, deux genres

Dans *Demos → Games*, deux jeux sans Story. Chacun montre des montages à reprendre. Modèles et matières : `tools/models/README.md`.

| Démo | Genre | À y prendre |
|---|---|---|
| **Hill Race** (`python3 tools/gen_hill_race.py`) | course de voitures | un véhicule, des portes à passer dans l'ordre, des textes devant la caméra |
| **The Night Gallery** (`python3 tools/gen_night_gallery.py`) | visite d'exposition | savoir ce qu'on regarde et combien de temps, un groupe servi six fois |

**Des objets à ramasser, autant qu'on veut**, sans un node par objet :

```
points (List Group) ─► Distances ◄─ position du joueur
Distances ─► Expression « just now »  x < 0.5 && a < 1.15 ? 1 : 0   (x : la liste « taken »)
just now ─► Expression « taken »      t < 0.1 ? 0 : max(x, a)       (x : sa propre liste)
taken ─► Scales d'Instance on Points (0.0001 : disparu)       taken ─► List Statistics, Sum : le score
```

*taken* se relit elle-même : c'est sa mémoire. Le `t < 0.1 ? 0` l'efface quand le jeu repart. Le même montage, avec un seul nombre, garde le vainqueur de *Hill Race*.

**Un véhicule** : trois intégrations. La touche pousse *Integrate* (la vitesse ; son *Damping* est le frottement, plus fort dans l'herbe), les flèches tournent un second *Integrate* (le cap), et la vitesse dans la direction du cap va dans *Integrate Vector* (la place). **Snap to Surface** le pose sur le terrain et le penche. Un *Spring* entre le cap et la direction suivie donne le dérapage.

**Des portes dans l'ordre** : un *Counter* donne le numéro de la prochaine, une formule sa place, une *Trigger Zone* posée là fait avancer le *Counter*.

**Un texte fixe à l'écran** : des *Text 3D* dans un *Merge*, à un mètre devant, dont *Matrix* reçoit celle de la caméra. Décocher *Cast Shadows* sur ce *Merge*, sinon le texte fait de l'ombre au sol.

**Ce qu'on regarde** : une *Trigger Zone* en cône sur la caméra, multipliée par une autre qui dit qu'on est assez près, dans un *Integrate*. Il compte les secondes de regard, et sert d'horloge à l'œuvre.

À savoir :

- Dans une formule, `180 / pi x` se lit `180 / (pi x)` : écrire `(180 / pi) x`.
- **Vue subjective** : dans *Follow Camera*, cocher *First Person*. Son corps, s'il doit se voir dans un miroir, marche juste derrière ses yeux (*The Night Gallery*).
- **Une forêt** : *Tree* en feuillage *clumps*, trois niveaux et peu de feuilles, mais grandes ; les points de *Scatter on Surface*, passés par *Split Vector List*, vont dans les listes X, Y, Z d'**Instance Spawner**. *Instance on Points* ne convient pas aux feuilles de *Tree* : il n'en copierait qu'une.
- **Les ombres** du *Living Sky* ne couvrent que *Shadow Range* mètres (34) autour de *Focus* : y relier la position du joueur ou du véhicule, sinon il n'en fait plus loin du centre.
- **Fluidité** : le halo du *Living Sky* (*Light Bleeding*) et l'anticrénelage du *Render* sont ce qui coûte le plus. De jour, 0 et 2 suffisent.
- *Terrain* prend 32, 64, 128 ou 256 cellules ; toute autre valeur écrite dans un fichier devient 128 sans prévenir.

## Ouvrir le Player

**Player** dans la palette pose trois choses : un groupe, un **Empty** relié à *Starts At*, et un modèle, Simon, relié à *Character*. Déplacer l'Empty déplace le départ ; le tourner (axe Y) change le regard de départ.

Double-clic pour entrer dans le groupe :

```
Move Input → Player Look → Capsule Controller → Biped Motion → Skin
                   └────────────→ Follow Camera → Camera
le modèle → Human Skeleton → Biped Motion
        └──────────────────────────────→ Skin
```

Chaque node se règle, se remplace ou s'enlève. La vitesse de marche est dans *walking speed* (a : vitesse, b : ce que la course ajoute) ; l'élan, le saut et la gravité, dans Capsule Controller ; la distance, dans Follow Camera ; toute l'allure (foulée, bras, rebond, course, repos, saut), dans **Biped Motion**.

**Ses fils sont de vrais fils**, dessinés au moment où on le pose : le sol, la Story. Un node posé ensuite et qui cherche le joueur (une zone, un animal) reçoit aussi le sien. Un fil coupé reste coupé. *Solid Things* se relie à la main ; un **Merge** en réunit plusieurs.

**Son corps** : relier un modèle à *Character*. S'il a un squelette humain nommé à la façon de Mixamo (Tripo, Mixamo et la plupart des outils de rig), il marche, court et saute avec ses propres os, sans réglage : *Fits Whatever Model Is Wired*, sur Human Skeleton, prend ses proportions tout seul. Sans modèle, on voit le mannequin de Biped Motion. Penser à sa taille : 1,7 à 1,8 m, avec *Scale* sur le modèle (0,017 pour un FBX en centimètres). Exemple : Simon, dans *The Garden Door* (`public/demos/simon.glb`, 340 Ko : une copie du FBX avec sa texture ramenée à 1 024 px).

**Une marche crédible tient d'abord à la vitesse.** Une personne marche à 1,2 ou 1,3 m/s, trottine à 2,8 et court à 3,5. À 3,4 m/s, une marche devient une course, et Biped Motion la joue comme telle. Un modèle aux jambes courtes demande une foulée un peu réduite (*Stride* 0,9) et plus de rebond (*Vertical Bob*), sinon il marche genoux pliés.

Pour un corps déplacé par un joueur, Biped Motion se règle sur *Clock : Played*, avec *Velocity*, *On the Ground* et *Ground* reliés au Capsule Controller et au sol. Sa sortie *Footfall* donne une impulsion à chaque pas.

| Sortie de la Story | Entrée du Player | Effet |
|---|---|---|
| Player Held | Held Still | il ne bouge plus pendant un dialogue, un menu, `lock on` |
| Teleport To, Teleport Now | les mêmes | `teleport @lieu yaw 90` |
| Shot, Shot FOV, In a Shot | Other View, Other View's FOV, Goes to It | la caméra passe au plan de l'histoire, puis revient |

**Ce que le groupe ne fait pas** : s'accroupir, et être lancé par un geyser. Pour le second, ouvrir le groupe et relier *Launch* du **Plume** à *Launch* du **Capsule Controller**. Pour porter un objet, voir **Attach**.

## Le personnage

**Person** a deux figures, au choix (*Figure*) :

- **Hiker** : la figure simple, par défaut.
- **Human** : le Human Skeleton de Tsuji, animé par Biped Motion. Ses pieds se posent sur le terrain, pente comprise. *Way of Walking* donne sa démarche (naturelle, fatiguée, en catimini…). Il porte les mêmes vêtements que le randonneur.

**Un modèle à soi pour une Person** (Tripo, Mixamo) : le relier à un **Human Skeleton** (*Fit To*, avec *Fits Whatever Model Is Wired*) et à un **Skin** (*Weights From* : le fichier), le squelette dans *Rig* du Skin, puis le Skin dans *Character*, avec *Figure : Human*. Relié seul, il serait porté d'un bloc, bras en croix. Il doit regarder vers +Z.

L'entrée **Character** reçoit ce que Tsuji sait déjà faire. Un fil gagne toujours sur la figure intégrée :

| Relié à Character | Ce qu'il apporte |
|---|---|
| **Skin** lié à un squelette humain (ou plusieurs, dans un Merge) | le corps, avec ses poids peints ; plusieurs personnages peuvent porter le même |
| **Human Skeleton** | ses proportions |
| **Biped Motion** | sa marche, sa course, son saut, sa chute et son repos (voir plus bas) |
| **Quadruped Motion** | quatre pattes : on joue un renard, un cheval, un chat |
| **Biped Pose**, **Biped Dance**, **Animation Clip** | sa façon de se tenir quand il ne marche pas |
| Un objet ou un modèle seul | avec *Human* : il est habillé sur le squelette (un FBX de type Mixamo garde ses propres poids) ; avec *Hiker* : il est porté d'un bloc |

### Définir les cinq états

**Biped Motion** et **Quadruped Motion** ont le même réglage, *Show and Set* (aussi en boutons dans la vue 3D) : *Idle, Walk, Run, Jump, Fall*. L'état choisi se joue sur place, en boucle, et le panneau ne montre que ses réglages. Sur *As It Moves*, le corps passe seul de l'un à l'autre selon sa vitesse, ses sauts et ses chutes. Le jeu utilise les états tels qu'ils sont réglés, quel que soit celui qu'on regarde.

- **Biped Motion** : *Runs Like* donne à la course un style à elle. *Idle Pose*, *Jump Pose* et *Fall Pose* reçoivent un Biped Pose, un Biped Dance ou un Animation Clip (un FBX de Mixamo) à la place des réglages.
  *Walk Clip* et *Run Clip* reçoivent la sortie *Clip* d'un Animation Clip : la marche ou la course enregistrée suit la vitesse du corps, foulée et cadence comprises, avec ou sans *In Place* dans Mixamo. Sans l'un des deux, Biped Motion garde sa propre allure pour celui-là. En reculant ou de côté, il reprend ses propres pas.
- **Quadruped Motion** se branche sur un **Quadruped Skeleton** (chien, renard, chat, loup, mouton, cerf, cheval, vache, ours, ou ses propres proportions). Il marche au pas ou à l'amble ; il court au trot, tölt, amble, petit galop, galop ou par bonds. Au repos il se tient debout, broute, s'assoit ou se couche.
- Hors d'un jeu, l'entrée *Jump* (ou *Jump Now*, avec des clés) le fait sauter. Si un autre node déplace le corps, relier son *Grounded* à *On the Ground* : il saute et tombe avec lui.

Les animaux intégrés d'**Animals** marchent avec ce même moteur : ils sautent un obstacle en courant, tombent d'un rebord, regardent celui qu'ils connaissent. L'entrée *Jump* en fait sauter un.

Une **Person** en *Human* marche dès que son emplacement bouge : avec des clés, ou une position reliée à *Position*.

`action wave` fait un geste (reach, strike, sit, phone, wave, cold). Un Biped Pose ou un Biped Dance qui a un nom devient un geste de plus : `action salut`. En jeu, ce node n'est alors plus affiché à part.

L'*Human* se met à courir vers 2,2 m/s, comme tout le monde.

## Animer : des timelines propres aux objets

Un **Timeline** est un groupe qui a sa propre tête de lecture, comme un clip dans Flash. Tout ce qu'il contient suit ses images : l'objet, son squelette, ses modificateurs, un dessin au Grease Pencil, un Biped Dance.

1. Clic droit sur l'objet → **Make Timeline** (ou Ctrl+Alt+G sur une sélection). Les nodes qui ne servent qu'à lui entrent avec lui ; un matériau partagé reste dehors. La node *Timeline* de la palette en pose un vide. Un groupe déjà fait en devient un avec *Has Its Own Timeline*.
2. Double-clic pour l'ouvrir : la timeline du bas, ses clés et ses repères sont alors les siens, avec son nom en rose. Play le montre en train de jouer, même s'il attend d'ordinaire un ordre.
3. *Root*, en haut du graphe, pour en sortir et retrouver la timeline du projet.

| Réglage | Effet |
|---|---|
| *Length* | sa durée, en images |
| *Plays* | en boucle, une fois, ou en aller-retour |
| *Starts by Itself* | décoché, il attend à son début |
| *Speed* | sa vitesse ; négative, il joue à l'envers |
| *Fade Between Sequences* | le temps de passer d'une séquence à l'autre, en secondes |
| *Play Input Plays* | ce que joue l'entrée *Play* : tout, ou une séquence |

### Les séquences

Un repère qui a un nom ouvre une **séquence**, jusqu'au repère nommé suivant. Un repère sans nom (un son, un arrêt) ne la coupe pas. Dans le tiroir, chaque séquence est une bande de couleur sous la règle :

- **▶** la montre seule, sans lancer le projet : ni histoire, ni sons.
- **⟳** la fait tourner en boucle jusqu'à nouvel ordre, d'où qu'on la joue ; sinon elle se joue une fois.
- **⇥** choisit où elle finit quand elle se joue une fois. Éteint, elle arrive sur la première pose de la séquence suivante : une porte qui s'ouvre finit « ouverte ». Allumé, elle s'arrête sur sa propre dernière image : un personnage qui salue ne prend pas la pose d'après. La dernière séquence et celles en boucle n'ont pas ce bouton.
- Chaque séquence a sa propre entrée *Play* sur la node. Renommer le repère garde les fils.
- Le bord au bout de la dernière bande se tire pour changer la durée du Timeline.

### Les fondus

*Fade Between Sequences* donne, en secondes, le temps de passer d'une séquence à l'autre : l'objet part de la pose affichée et rejoint la nouvelle séquence, qui joue déjà. À 0, le passage est net. L'histoire peut choisir pour une fois : `play heros saluer in 0.3`, ou `in 0` pour couper net.

Un fondu interrompu par un autre repart de ce qu'on voit, et une rotation prend le chemin le plus court. Le fondu porte sur ce qui a des clés : un dessin, un Biped Dance ou un Animation Clip change d'un coup. *Go to a marker*, le tour d'une boucle et l'aperçu **▶** à l'arrêt restent nets ; pour voir un fondu, lancer Play puis cliquer les **▶** des bandes.

**Character in Sequences** (Demos → *Rig / IK*, `tools/gen_character_demo.py`) montre un personnage complet : `wait` et `walk` en boucle, `wave` une fois, et 0,3 s de fondu. Deux Compare suffisent à passer de la marche au repos, et un repère à la dernière image du salut dit `play hero wait in 0.4`.

### Poser les clés

- **K** sur un réglage pose ou retire sa clé ; Ctrl+Z l'annule, sans quitter le Timeline ouvert.
- **●** (clé automatique), près du bouton Play ou sur la barre du bas : tant qu'il est rouge, ce qu'on déplace ou règle est gardé en clé à l'image courante. La première fois, la valeur de départ est aussi gardée à l'image 0 : déplacer un objet à l'image 20 le fait donc y aller. Vaut pour les nombres, les positions, les poses de squelette et les points d'une courbe ; pas pour les couleurs, les cases à cocher, ni les réglages d'un outil (pinceau) ou du rendu. Rien n'est gardé pendant la lecture, et le bouton est éteint à chaque ouverture.
- **Squelettes et courbes** : dans un Timeline ouvert, leurs points se tirent à la souris dans la vue 3D, avec leur palette. Quand la pose a des clés, les poignées suivent la tête de lecture : on corrige la pose qu'on voit. Avec ●, tirer une main suffit à poser la clé.
- **Grease Pencil** : sélectionné dans un Timeline ouvert, il se dessine image par image sur la timeline de ce Timeline.

**Par des fils** : *Play* et *Stop* réagissent quand l'entrée s'allume, *Go to Frame* montre l'image donnée. En sortie : *Playing*, *Frame*, *Marker*, *Finished*.

**Par l'histoire**, avec le nom du Timeline :

```
play porte             // tout, selon son réglage ; repart d'où il était en pause
play porte ouvrir      // la séquence « ouvrir »
play heros marche loop // cette séquence en boucle, même si elle est réglée sur une fois
play heros saluer in 0.3  // en fondu, en 0,3 seconde
pause porte
```

La partie sauvegardée garde les portes ouvertes. Un repère qui n'existe pas s'affiche en badge sur la node.

**Par des repères qui agissent** : dans un Timeline ouvert, double-clic sur un repère pour lui donner un nom et des actions, en cartes. Elles arrivent quand la tête de lecture passe dessus.

- *Stop here* : le Timeline attend là. *Play* le fait repartir de cet endroit.
- *Go to a marker* : il continue depuis un autre repère, pour une boucle dans une partie du clip.
- Toutes les étapes de l'histoire : un son, un événement, une variable, un autre Timeline à jouer. Elles passent par l'histoire `main`. Sans Story dans la scène, seuls les sons et *play* / *pause* fonctionnent ; le reste s'affiche en badge.

Une porte à une seule touche tient en deux repères : `fermee` au début et `ouverte` au milieu, chacun avec *Stop here*, et `play porte` sur la poignée.

Déplacer la tête de lecture à la main ne déclenche rien. `play porte ouvrir` ignore un *Stop here* posé sur `ouvrir` lui-même. Les repères de la timeline du projet n'ont pas d'actions.

À savoir :

- Seule l'image est locale. Le temps continu reste celui du projet : un Wiggle ou des particules continuent quand le Timeline s'arrête.
- En pause, déplacer la tête de lecture du projet montre un Timeline en boucle à la bonne image, et un Timeline déclenché à son début.
- Une copie est indépendante de l'original.

## Jouer sur des cases : Tile Board

**Tile Board** est un plateau de cases à peindre, avec un jeu au pas à pas : murs, blocs à pousser, trous, joueur, retour en arrière. Il ne connaît aucun jeu en particulier ; posé seul, il montre un petit jeu de caisses. Sans joueur, il sert à disposer des objets sur une grille.

- **Levels** : un pinceau par sorte de case, un bouton *New level*. Le panneau dit aussitôt si le niveau peut être gagné, en combien de pas, et peut montrer la solution. *Text* donne le même contenu en lettres.
- **Tiles** : ce que veut dire chaque lettre. Un nom, un rôle (*floor, mark, gap, wall, block, player*), une hauteur, une couleur, et l'objet relié auquel elle ressemble (*Object 1, 2…* : un modèle, une sculpture). À 0, une forme simple.
- **Rules** : deux conditions. *A Step Is Allowed If* est lue sur la case d'arrivée, une fois le pas fait ; *Won If* dit quand c'est gagné. Elles connaissent `steps`, `pushes`, `row`, `column`, `shade`, `on_target` (la case du joueur), `crate` (combien il y en a), `crate_on_target`.

| Jeu | A Step Is Allowed If | Won If |
|---|---|---|
| Labyrinthe | | `on_exit` |
| Caisses à ranger | | `crate_on_target == crate` |
| En moins de 20 pas | `steps <= 20` | `on_exit` |
| Rester à l'ombre | `shade` | `on_well` |
| Rester au soleil | `!shade` | `on_exit` |

Une condition lit aussi les variables de *What Happens*. Laisser des espaces autour du signe moins : `keys - 1` ; `keys-1` serait lu comme un seul nom.

### Clés, portes, boutons : What Happens

Trois sortes de cartes, une chose par ligne. *Text* montre la même chose en texte :

```
var keys 0
when enter key set keys = keys + 1 becomes floor
when enter door if keys > 0 set keys = keys - 1 becomes floor
show door open if keys > 0
```

- **Variable** : un nombre du plateau. Il repart avec le niveau, un retour en arrière le rend, et la recherche de solution en tient compte.
- **When a Square…** : le joueur entre (`enter`) ou sort (`leave`), un bloc couvre (`covered`) ou découvre (`uncovered`). *Only If* pose une condition, *Changes* modifie des variables (`;` entre deux), *The Square Becomes* change la case en un autre sol, ou en trou.
- **Show a Sequence While…** : la séquence que joue l'objet de la case tant qu'une condition est vraie (voir plus bas).

| Idée | Réglage |
|---|---|
| Porte à clé | les lignes ci-dessus, et *A Step Is Allowed If* : `!on_door \| keys > 0` |
| Glace fragile | `when leave thin becomes hole` (`hole` : une case *gap*) |
| Porte tenue ouverte par un bloc sur un bouton | *A Step Is Allowed If* : `!on_door \| crate_on_button > 0` |

La condition d'un pas est lue avant *What Happens* : la clé ouvre la porte, puis elle est dépensée. Elle vaut pour le joueur, pas pour les blocs.

### Glisser, être envoyé ailleurs

Dans **Tiles**, *Whoever Comes onto It* vaut pour le joueur et pour les blocs :

- **Slides On** : on continue tout droit jusqu'à une case qui ne glisse pas, un obstacle, ou une case que la règle refuse. Le tout compte pour un seul pas.
- **Is Sent Elsewhere** : on ressort à la case suivante du même nom, dans l'ordre de lecture ; deux portails du même nom forment donc une paire. *Sent to* donne le nom d'une autre sorte de case, pour un sens unique. Si la sortie est occupée, on reste à l'entrée.

### Des objets animés

Mettre l'objet (modèle, sculpture) dans un **Timeline**, et relier ce Timeline à *Object 1, 2…* : **chaque copie a sa propre tête de lecture**. Il suffit de nommer les repères du Timeline ; un nom absent est ignoré.

| Repère | Joué par |
|---|---|
| `idle` | tous, le reste du temps (le mettre en boucle) |
| `walk`, `push`, `slide`, `send`, `arrive`, `blocked`, `refused` | le joueur |
| `push`, `slide`, `send`, `arrive` | le bloc poussé |
| `enter`, `leave`, `covered`, `uncovered` | la case |
| `gone` | la case qui devient autre chose, avant de disparaître |
| `won` | tous |

Une porte a plutôt un repère par état : `show door shut if keys == 0` et `show door open if keys > 0`.

- Un Timeline sans aucun de ces repères joue comme il est réglé, le même pour toutes les copies.
- Si le plateau commande tout, décocher *Starts by Itself* : sinon le Timeline joue aussi pour lui-même, et ses repères sonnent en plus.
- Relier le Timeline directement. Derrière un modificateur, toutes les copies montrent la même image.
- Une séquence garde sa propre vitesse ; *Seconds per Step* règle le déplacement.
- Chaque pose différente au même instant est calculée à part : des dizaines de copies lourdes et décalées ralentissent la scène.

**Instance Spawner** sait aussi semer un Timeline : ses copies bougent ensemble, ou décalées avec *Timelines Out of Step*. *GPU Instancing* ne le permet pas.

**L'ombre** : une pièce couvre les cases derrière elle, *Shadow Length* cases par unité de hauteur. *Light Turns at Each Step* fait tourner la lumière d'autant de quarts de tour à chaque pas. Relier *Light Matrix* à la *Matrix* d'un **Directional Light** placé en 0 0 0 : l'ombre affichée est alors celle de la règle. Avec *Longest Side* au-delà de 0, l'ensemble est mis à l'échelle, ombres comprises.

### Laisser tourner la vue : Orbit Camera

**Orbit Camera** (*Scene → Camera*) tourne autour d'une cible pendant que la scène joue : glisser pour tourner, molette pour s'approcher, double-clic pour revenir à la vue de départ, stick droit à la manette. Elle sert aussi bien à présenter un objet ou une maquette qu'à jouer.

1. Relier *Matrix* et *FOV* à une **Camera** laissée en 0 0 0, sans rotation ni *Use Target*.
2. Régler la vue de départ : *Distance*, *Around*, *Above*. *Looks Higher than the Target* relève le regard, pour montrer l'horizon en gardant la cible dans le bas de l'image.
3. Donner les limites : de combien on peut tourner, monter, s'approcher. *Turns by Itself when Left Alone* la fait tourner seule.

Sur un Tile Board, relier son *Yaw* à *View* : « haut » veut alors dire « vers le fond de l'image », d'où qu'on regarde. *View* accepte aussi la matrice d'une autre caméra. Sans fil, « haut » reste le haut du plateau.

### Choisir un niveau, reprendre sa partie

Dans *Progress* :

- **Screen to Choose a Level** : la touche **L** (ou *Start* à la manette), ou le bouton en bas à droite, montre tous les niveaux. Chacun est dessiné d'après ses cases, avec le plus petit nombre de pas qu'on y a mis. Un niveau s'ouvre quand le précédent est gagné. Le plateau attend pendant qu'on choisit, et un niveau commencé reprend où il en était.
- **Remembers the Levels Won** : un nom, et le navigateur garde la partie. Elle reprend au niveau où l'on était. Donner à chaque jeu son propre nom ; vide, rien n'est gardé.

Pour travailler sur un niveau précis, mettre *Level Shown and Started* à son numéro : la partie gardée n'est alors pas reprise. Elle retient les niveaux par leur titre : on peut les déplacer, mais un niveau renommé est à regagner.

**Ce que le plateau dit**, chaque fois par une sortie :

| Sortie | Vaut |
|---|---|
| *Level Begins, Step, Push, Slide, Sent Elsewhere, Refused by the Rule, Blocked, Undo* | 1 le temps d'une image, quand cela arrive |
| une par carte *When a Square…* (`enter key`) | 1 le temps d'une image |
| une par *Variable* (`keys`) | sa valeur |
| *Won* | 1 dès que le dernier pas est fait, et tant que c'est gagné |
| *Steps, Pushes, Level, How Many Levels, Level Name, Level Hint* | où l'on en est |
| *Value of a Rule* | le résultat d'une règle au choix (`crate_on_button > 0`) |

Et ce qu'on peut lui demander, par une entrée : *Level*, *Restart* (une impulsion), *Held Still*, *Color Spreading*. Relier *Player Held* de la Story à *Held Still* : le plateau attend la fin d'un dialogue.

Avec une Story, une prise `in` par chose à entendre, et un seul `out` pour ce qui change :

```
Step ─► in board_step          sound snowstep
Won ─► in board_won            tween night 1 4
out night ─► Expression 17.5 + 5x ─► heure du ciel
          └► Expression 6 - 5.1x ─► force du soleil
          └► Color Spreading du plateau
```

Trois exemples, dans Demos → *Games* : **Snow at Noon** (`tools/gen_snow_at_noon.py`), dix niveaux, pour l'ombre et la lumière, un pas au soleil payé d'une poignée de neige et le marbre où l'on glisse ; **Gone Fishing** (`tools/gen_gone_fishing.py`) pour la clé, la porte, la glace, les téléporteurs et les objets animés ; **The Keeper's Memory** (`tools/gen_keeper.py`) pour un plateau qui raconte : il dit à la Story ce qui a retrouvé sa place, elle répond par la pièce suivante, la couleur et la musique. Limites : un seul joueur, un bloc poussé à la fois, 24 cases de côté.

### Un jeu de balle avec la physique

Exemple complet : **Three Holes Before Tea** (`tools/gen_minigolf.py`), un minigolf fait avec les nodes existants.

- **Frapper** : une *Force* sur le Rigid Body de la balle, le temps d'un instant. Elle agit tant qu'elle est là, et cesse avec elle.
- **Remettre la balle au départ** : donner la place à sa *Matrix*, puis une impulsion à *Reset* du Physics World. Chaque corps repart d'où le graphe le place.
- **Rouler sans accrocher** : sur le Rigid Body du sol, *Balls Roll Smoothly over Its Edges*. Les faces du modèle doivent regarder vers l'extérieur.
- **Un obstacle qui tourne** : un corps *dynamic*, sans gravité, tenu par un **Constraint** en *hinge* avec un moteur en *velocity*.
- **Viser** : le *Yaw* d'une Orbit Camera. Pour suivre la balle et changer de sens à chaque trou, *Parent* place la caméra dans le repère de la balle.

Le détail du parcours et des réglages : `tools/golf/README.md`.

## Raconter

**Story → Open the story editor** : les scènes à gauche, les étapes de la scène à droite, en cartes. Une scène a un nom et un moment où elle arrive.

Elle ne parle au reste que **par des fils**. Le script déclare ses prises : `in` pour ce qu'elle entend, `out` pour ce qu'elle change (voir *La Story par des fils*). Un seul `out` suffit souvent : une **Expression** par réglage en tire l'heure, une lampe, une brume.

- `set sky.hour 21`, `link …` n'existent plus : le node le signale et dit quoi faire. À la place : `out hour 17`, relié à *Hour* du ciel, puis `tween hour 21 8`.
- `event bell` ne sert plus qu'entre scènes, ou depuis un repère de Timeline : quelqu'un doit écrire `emit bell`. Sinon, le node le signale.
- `play porte` joue toujours un Timeline par son nom : il est du ressort de l'animation (voir *Animer*).
- `action wave` sort par *Gesture Asked For*, à relier à *Action* d'une Person.

Le même script en texte :

```
in au_puits
place puits 0 -8
var pieces 0

== bonjour
when start
think Encore un matin gris.
objective Rejoindre le puits @puits

== le_puits
when au_puits & pieces < 3
say Le puits: Encore toi ?
choice Que répondre ? | Bonjour -> gentil | Rien -> silence
```

`[repeat]` : la scène peut se rejouer. `[side]` : elle se joue à côté du récit principal. `{pieces}` affiche une variable.

### La Story par des fils

Le script peut déclarer ses propres prises, avant la première scène :

```
in knock            // une prise à gauche : when knock, until knock, {knock}
out open 0          // une prise à droite : set open 1, tween open 1 1.8

== opens
when knock
tween open 1 1.8
```

- Un `in` se lit comme une variable et ne s'écrit pas. Une impulsion d'une seule image est entendue.
- Un `out` est une variable que l'on peut brancher : une lampe, une porte, un son. Les `var` restent internes.
- Un texte entre guillemets (`out mood "calm"`) donne une prise de texte.
- Un lieu sans coordonnées (`place puits`) est une prise, *@puits* : y relier un objet, un Empty, une position ou une matrice. Le lieu est au milieu de ce que l'objet montre, et le suit s'il bouge : repère de l'objectif et `teleport @puits` compris. Dans l'éditeur : *Places* → *Wired object*. Avec des coordonnées (`place puits 0 -8`), il reste fixe et n'a pas de prise.
- Si l'on renomme ou retire une ligne déjà branchée, la prise reste, marquée *not in the script*, et le node le signale.
- Les boucles sont permises (joueur → zone → Story → porte → joueur) : un fil de la boucle a une image de retard.

Deux nodes de la catégorie *Logic* vont avec :

- **Trigger Zone** : dit quand quelque chose entre dans une sphère, une boîte ou un cône (le champ d'une caméra). *Inside, Enter, Leave, Distance, Which Zone*. Une liste de points fait autant de zones. Le cône ne tient pas compte des obstacles. Son volume se voit dans la vue 3D sans rien relier : cliquer son contour la sélectionne, et le gizmo la déplace, la tourne et la redimensionne. Reliée à un objet, elle le suit, et seule sa taille se règle au gizmo. Pendant le jeu, seule la zone sélectionnée reste visible ; elle se remplit quand quelqu'un est dedans.
- **Counter** : compte les impulsions, avec ou sans limites. Quand une Story enregistre la partie (`save`), sa valeur l'est aussi, et *Continue* la rend : l'objet pris reste pris. Décocher *Kept in the Saved Game* pour un compteur qui doit repartir de zéro.

- **Attach** (catégorie *Transform*) : fait suivre un objet par un autre, tant qu'on le demande. Relier l'objet, puis son porteur dans *Holder* : une matrice, un objet, une position. *Held While On* suit une valeur ; *Attach* et *Release* sont des impulsions. *Stays Upright* le garde droit, pour une lanterne ou une tasse. Lâché, il reste là, ou se pose sur le terrain relié à *Ground*.

Pour mettre quelque chose **dans la main du joueur**, relier *Right Hand*, sortie du Player, à *Holder*. Un Player posé avant cette sortie ne l'a pas : en poser un neuf.

Le plus court exemple, avec un dialogue : **New game**. Avec un personnage qui sort de chez lui et un objet porté : **The Island**.

## Jouer

- **Play** dans l'éditeur, ou **▶ Play full window** dans Demos → *Games*, ou l'adresse `/#/play/demo_game_island.tsuji`.
- **Play from here**, dans l'éditeur d'histoire, commence à n'importe quelle scène comme si les précédentes avaient eu lieu : variables, notes et objectif compris. Le joueur, lui, reste où il était.

## Pour écrire un node de jeu

- `auto` sur une entrée et `provides` sur une sortie (`sockets.ts`) les relient sans fil ; voir `autoWiring.ts`. Entre un groupe et un node, `dropWires.ts` pose de vrais fils au dépôt.
- `paramHandles` avec `paramHandleDots` donne les points à tirer dans la vue ; `gameHandles.ts` a les cas courants.
- `kind: "cards"` dans un champ montre un texte en cartes ; un schéma décrit chaque ligne (`game/cards/`).
- `setNodeIssues` signale une faute sur le node.

**Un node qui a quelque chose à enregistrer** le dit par `keepValue` et le reprend par `givenValue` (`savedValues.ts`) : voir Counter.

## Limites

- Un objet qui sert de sol est lu d'en haut : on marche sur sa surface la plus haute, jamais sous un pont ni dans une maison. Relier le terrain seul, et passer les bâtiments par *Solid Things*.
- Le sol lu couvre un carré centré sur l'origine : un petit terrain placé très loin perd en précision.
- Pendant qu'on sculpte ou qu'on anime un sol relié, il est lu grossièrement ; il redevient précis un quart de seconde après.
- Le joueur s'arrête au bord du sol, et là où l'eau d'une mer à 0 lui viendrait à la taille (*Will Not Walk Below Ground Y*, dans Capsule Controller). Parti d'un sol plus bas que cette limite, il l'ignore.
- Un modèle sans os habillé par *Human* doit se tenir debout, bras écartés ou le long du corps, tourné vers +Z.
- Un Human coûte environ 0,2 à 0,3 ms par image, plus son Skin (environ 1 ms pour 20 000 sommets).
- Les gestes des jambes (s'asseoir, se baisser) attendent que le personnage s'arrête.
- Les textes à l'écran et les sons d'ambiance ne sont pas dans un export vidéo.
- La sauvegarde est dans le navigateur (`localStorage`), une par histoire. Elle garde la Story, la place du joueur, les Timelines qu'elle a joués et les Counters ; pas les autres mémoires (Integrate, Trigger Zone, plateau d'un Tile Board, qui garde lui-même ses niveaux gagnés).
- Deux Player dans un même graphe : ce qui se relie tout seul suit le premier.
