# Tsuji comme moteur de jeu

La catégorie **Game** sert à faire un jeu d'aventure en 3D dans le graphe, presque sans fils. « Ce que gardent les pierres » (`public/demos/demo_game_iceland.tsuji`) en est l'exemple complet : 245 nodes, 93 fils, dont la plupart sont la musique et les formes données aux objets.

Trois gestes : **poser, raconter, jouer**.

## Commencer

Le bouton manette de la barre du haut, **New game**, ouvre un petit jeu qui marche déjà : une île, un ciel, une mer, de l'herbe, un joueur, quelqu'un à qui parler, une lanterne à allumer. Appuyer sur Play, puis tout changer.

À la main, il suffit d'un **Player** : sans paysage, il marche sur un sol plat. Ajouter un **Landscape**, puis un **Living Sky** : ils se trouvent tout seuls.

## Poser : un monde sans fils

Le sol, le ciel, le joueur, l'écho et les choses solides se relient d'eux-mêmes. Une entrée reliée ainsi a une pastille en pointillés. Un fil tiré à la main gagne toujours : c'est la façon de dire « celui-là, pas l'autre ».

| Pour | Node |
|---|---|
| Le terrain | **Landscape** : partir d'une île toute faite, puis ajouter des cartes (montagne, chemin, falaise, rivière, sol peint) |
| Le ciel, la lumière, le brouillard et le rendu de l'image | **Living Sky** : choisir une ambiance, tourner l'heure |
| Eau, lave, herbe | **Water Surface**, **River, Fall & Lava**, **Wild Grass & Flowers** |
| Rochers par centaines | **Scatter on Landscape**, avec l'objet à répéter |
| Le joueur | **Player** : commandes, corps, personnage et caméra en un seul node |
| Tout objet qui compte | **Interactive Object** : où il est, quand il réagit, ce qui arrive alors |
| Des lieux qui réagissent quand on y entre | **Interaction Zones** |
| Des choses à ramasser | **Pickups** |
| Des gens et des bêtes | **Person**, **Animals**, **Moves When Unseen** |
| Effets | **Plume** (geyser, vapeur, fumée, lave, lucioles…), **Rain, Snow & Ash**, **Circling Birds**, **Echo Pulse** |
| Un objet simple, forme par forme | **Kitbash**, **Cave Tunnel** (*Modeling*) |

Quand un de ces nodes est sélectionné, des **points blancs** montrent dans la vue 3D où sont ses éléments : cliquer, puis tirer une flèche.

Les listes (paysage, zones, objets à ramasser, formes) sont des **cartes** à ouvrir, déplacer, ajouter. Le bouton *Text* montre la même chose en texte, pour copier ou chercher. Ajouter une carte ne remodèle pas les montagnes voisines ; pour une autre montagne avec les mêmes nombres, changer *Variation*.

Une faute s'affiche **sur le node**, avec un badge rouge et le numéro de la ligne.

## Se servir de ce que Tsuji a déjà

Un fil gagne toujours sur ce que le node apporte lui-même.

| Relié à | Ce qu'on peut brancher |
|---|---|
| **Kitbash** → *Object 1, 2, 3…* | n'importe quel objet : modèle importé, sculpture, SDF, autre Kitbash. Il garde ses matériaux. Une carte **Object** le place parmi les formes, autant de fois qu'on veut ; sans carte, il est là où il était |
| **Landscape** → *Ground* | un **Terrain**, un maillage sculpté, un modèle : c'est lui, le sol du jeu. *A Wired Ground* choisit : il garde son aspect, ou il prend l'aspect du Landscape et ses cartes (chemins, rivières, sol peint) le transforment |
| **River, Fall & Lava**, **Cave Tunnel** → *Path* | une courbe dessinée, au lieu de la liste de points |
| **Animals** → *Body* | un **Quadruped Motion**, ou un **Skin** lié à lui : il vit à la place du renard ; tout autre objet tourné vers +Z avance par petits bonds |
| **Pickups** → *Points* | une liste de points ; les choses s'appellent alors `item1`, `item2`… |
| **Player** → *Solid Things* | un objet solide de plus, ajouté à ceux qui se trouvent tout seuls |

**Un Terrain suffit** : dans un graphe sans Landscape, il est le sol de tout le monde, sans aucun fil. L'entrée *Landscape* d'un seul node accepte aussi un objet : lui seul s'y pose.

## Le personnage

**Player** et **Person** ont le même choix, *Figure* :

- **Hiker** : la figure simple, par défaut.
- **Human** : le Human Skeleton de Tsuji, animé par Biped Motion. Ses pieds se posent sur le terrain, pente comprise. *Way of Walking* donne sa démarche (naturelle, fatiguée, en catimini…). Il porte les mêmes vêtements que le randonneur.

L'entrée **Character** reçoit ce que Tsuji sait déjà faire. Un fil gagne toujours sur la figure intégrée :

| Relié à Character | Ce qu'il apporte |
|---|---|
| **Skin** lié à un squelette humain (ou plusieurs, dans un Merge) | le corps, avec ses poids peints ; plusieurs personnages peuvent porter le même |
| **Human Skeleton** | ses proportions |
| **Biped Motion** | sa marche, sa course, son saut, sa chute et son repos (voir plus bas) |
| **Quadruped Motion** | quatre pattes : on joue un renard, un cheval, un chat |
| **Biped Pose**, **Biped Dance**, **Animation Clip** | sa façon de se tenir quand il ne marche pas |
| Un objet ou un modèle seul | avec *Human* : il est habillé sur le squelette (un FBX de type Mixamo garde ses propres poids) ; avec *Hiker* : il est porté d'un bloc |

### Character Behavior : tout ce que fait le personnage

**Character Behavior** se branche dans *Character* d'un Player ou d'une Person. Il a une entrée par action : *Idle, Walk, Run, Jump, Fall, Crouch, Crouch Walk, Take, Put Down*, puis *My Action 1, 2…*. Sans rien, chaque action a déjà son animation ; une entrée la remplace. Toutes acceptent la sortie *Clip* d'un **Animation Clip** (Mixamo), et la *Pose* d'un Biped Pose ou d'un Biped Dance, sauf la marche et la course, qui demandent un clip.

- *Body or Biped Motion* : le corps (Skin, Human Skeleton, modèle), ou un Biped Motion, qui garde sa démarche là où rien d'autre n'est branché. Vide : le randonneur.
- *Show* joue une action sur place, tant que le node n'est branché à personne.
- **Se baisser** : tenir **C** (réglable). Le personnage est plus bas (1,30 m), plus lent, passe sous les obstacles et ne se relève pas s'il n'a pas la place.
- **Prendre** : un Interactive Object qui *Disappears After* est ramassé par la main : le joueur s'approche, se penche, et l'objet part au moment du contact (*Take: the hand touches at*). Avec *Can Be Carried*, il reste dans la main, puis E le repose devant soi. L'histoire lit `held_nom` et entend `put_nom` ; l'endroit est gardé dans la sauvegarde.
- **My Actions** : une carte par action (nom, touche, geste, événement, durée). La première carte joue *My Action 1*, et ainsi de suite. Une histoire la demande par son nom : `action salut`.

### Définir les cinq états

**Biped Motion** et **Quadruped Motion** ont le même réglage, *Show and Set* (aussi en boutons dans la vue 3D) : *Idle, Walk, Run, Jump, Fall*. L'état choisi se joue sur place, en boucle, et le panneau ne montre que ses réglages. Sur *As It Moves*, le corps passe seul de l'un à l'autre selon sa vitesse, ses sauts et ses chutes. Le jeu utilise les états tels qu'ils sont réglés, quel que soit celui qu'on regarde.

- **Biped Motion** : *Runs Like* donne à la course un style à elle. *Idle Pose*, *Jump Pose* et *Fall Pose* reçoivent un Biped Pose, un Biped Dance ou un Animation Clip (un FBX de Mixamo) à la place des réglages.
  *Walk Clip* et *Run Clip* reçoivent la sortie *Clip* d'un Animation Clip : la marche ou la course enregistrée suit la vitesse du corps, foulée et cadence comprises, avec ou sans *In Place* dans Mixamo. Sans l'un des deux, Biped Motion garde sa propre allure pour celui-là. En reculant ou de côté, il reprend ses propres pas.
- **Quadruped Motion** se branche sur un **Quadruped Skeleton** (chien, renard, chat, loup, mouton, cerf, cheval, vache, ours, ou ses propres proportions). Il marche au pas ou à l'amble ; il court au trot, tölt, amble, petit galop, galop ou par bonds. Au repos il se tient debout, broute, s'assoit ou se couche.
- Hors d'un jeu, l'entrée *Jump* (ou *Jump Now*, avec des clés) le fait sauter. Si un autre node déplace le corps, relier son *Grounded* à *On the Ground* : il saute et tombe avec lui.

Les animaux intégrés d'**Animals** marchent avec ce même moteur : ils sautent un obstacle en courant, tombent d'un rebord, regardent celui qu'ils connaissent. `set renard.jump 1` en fait sauter un.

Une **Person** en *Human* marche dès que son emplacement bouge : `tween ada.location.x 12 6`.

`action wave` fait un geste (reach, strike, sit, phone, wave, cold). Un Biped Pose ou un Biped Dance qui a un nom devient un geste de plus : `action salut`. En jeu, ce node n'est alors plus affiché à part.

L'*Human* se met à courir vers 2,2 m/s, comme tout le monde : à la vitesse de marche par défaut (3,4), il trottine. Pour le voir marcher, baisser *Walking Speed* vers 1,6.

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

**Character in Sequences** (Demos → *Rig / IK*, `tools/gen_character_demo.py`) montre un personnage complet : `repos` et `marche` en boucle, `salut` une fois, et 0,3 s de fondu. Deux Compare suffisent à passer de la marche au repos, et un repère à la dernière image du salut dit `play heros repos in 0.4`.

### Poser les clés

- **K** sur un réglage pose ou retire sa clé ; Ctrl+Z l'annule, sans quitter le Timeline ouvert.
- **●** (clé automatique), près du bouton Play ou sur la barre du bas : tant qu'il est rouge, ce qu'on déplace ou règle est gardé en clé à l'image courante. La première fois, la valeur de départ est aussi gardée à l'image 0 : déplacer un objet à l'image 20 le fait donc y aller. Vaut pour les nombres, les positions, les poses de squelette et les points d'une courbe ; pas pour les couleurs, les cases à cocher, ni les réglages d'un outil (pinceau) ou du rendu. Rien n'est gardé pendant la lecture, et le bouton est éteint à chaque ouverture.
- **Squelettes et courbes** : dans un Timeline ouvert, leurs points se tirent à la souris dans la vue 3D, avec leur palette. Quand la pose a des clés, les poignées suivent la tête de lecture : on corrige la pose qu'on voit. Avec ●, tirer une main suffit à poser la clé.
- **Grease Pencil** : sélectionné dans un Timeline ouvert, il se dessine image par image sur la timeline de ce Timeline.

**Par des fils** : *Play* et *Stop* réagissent quand l'entrée s'allume, *Go to Frame* montre l'image donnée. En sortie : *Playing*, *Frame*, *Marker*, *Finished*.

**Par l'histoire**, ou la case *Then* d'un objet, avec le nom du Timeline :

```
play porte             // tout, selon son réglage ; repart d'où il était en pause
play porte ouvrir      // la séquence « ouvrir »
play heros marche loop // cette séquence en boucle, même si elle est réglée sur une fois
play heros saluer in 0.3  // en fondu, en 0,3 seconde
pause porte
set porte.clipSpeed 2
```

La partie sauvegardée garde les portes ouvertes. Un repère qui n'existe pas s'affiche en badge sur la node.

**Par des repères qui agissent** : dans un Timeline ouvert, double-clic sur un repère pour lui donner un nom et des actions, en cartes. Elles arrivent quand la tête de lecture passe dessus.

- *Stop here* : le Timeline attend là. *Play* le fait repartir de cet endroit.
- *Go to a marker* : il continue depuis un autre repère, pour une boucle dans une partie du clip.
- Toutes les étapes de l'histoire : un son, un événement, un réglage, un autre Timeline à jouer. Elles passent par l'histoire `main`. Sans Story ni Player dans la scène, seuls les sons et *play* / *pause* fonctionnent ; le reste s'affiche en badge.

Une porte à une seule touche tient en deux repères : `fermee` au début et `ouverte` au milieu, chacun avec *Stop here*, et `play porte` sur la poignée. **Le moulin** (Demos → *Games*, `tools/gen_timelines_game.py`) montre cette porte, une roue en boucle et un meunier dont un repère lance la roue.

Déplacer la tête de lecture à la main ne déclenche rien. `play porte ouvrir` ignore un *Stop here* posé sur `ouvrir` lui-même. Les repères de la timeline du projet n'ont pas d'actions.

À savoir :

- Seule l'image est locale. Le temps continu reste celui du projet : un Wiggle ou des particules continuent quand le Timeline s'arrête.
- En pause, déplacer la tête de lecture du projet montre un Timeline en boucle à la bonne image, et un Timeline déclenché à son début.
- Une copie est indépendante de l'original.

## Raconter

**Story → Open the story editor** : les scènes à gauche, les étapes de la scène à droite, en cartes. Une scène a un nom et un moment où elle arrive.

Un objet, une zone, un geyser se font entendre **par leur nom** : l'objet nommé `puits` déclenche `event puits`. Pour une réaction simple, pas besoin de scène : la case *Then* de l'objet suffit.

L'histoire peut **tourner n'importe quel réglage de n'importe quel node**, par son nom :

```
tween sky.hour 21 8                    // le soir tombe en 8 secondes
set porte.visible 0
link lampe.glow allumee * 2 over 0.5   // suit une variable, avant la première scène
```

Le nom est celui du champ *Name* du node, sinon le dernier mot de son type (`sky`, `player`). Plusieurs nodes du même nom bougent ensemble : dans le jeu islandais, toutes les fenêtres s'appellent `fenetres`.

Le même script en texte :

```
place puits 0 -8
var pieces 0

== bonjour
when start
think Encore un matin gris.
objective Rejoindre le puits @puits

== au_puits
when event puits & pieces < 3
say Le puits: Encore toi ?
choice Que répondre ? | Bonjour -> gentil | Rien -> silence
```

`[repeat]` : la scène peut se rejouer. `[side]` : elle se joue à côté du récit principal. `{pieces}` affiche une variable.

## Jouer

- **Play** dans l'éditeur, ou **▶ Play full window** dans Demos → *Games*, ou l'adresse `/#/play/demo_game_iceland.tsuji`.
- **Play from here**, dans l'éditeur d'histoire, commence à n'importe quelle scène comme si les précédentes avaient eu lieu : variables, notes et objectif compris. Le joueur, lui, reste où il était.

## Modifier le jeu islandais

`tools/iceland/landscape.txt` (l'île), `story.txt` (le script), `props.py` (les objets), puis `python3 tools/gen_iceland_game.py`. Les tests de `src/shared/game/` vérifient que chaque événement attendu est émis, que chaque réglage tourné existe et que rien n'est posé dans la mer.

### La musique du jeu islandais

La partition est dans `tools/iceland/music.py` : un thème de seize mesures en cinq phrases, une par pierre. `link theme2.level (pierres >= 2) * lead * …` : tant que la pierre manque, sa phrase est un silence. À l'aube, `set accords.numerals "…"` pose les mêmes notes sur d'autres accords. L'histoire règle la musique comme n'importe quel node.

## Pour écrire un node de jeu

- `auto` sur une entrée et `provides` sur une sortie (`sockets.ts`) les relient sans fil ; voir `autoWiring.ts`. `providesLast` marque un remplaçant (le Terrain, faute de Landscape). `autoLate` lit la valeur de l'image précédente, quand deux nodes ont besoin l'un de l'autre ; `autoMany` rassemble une liste.
- `paramHandles` avec `paramHandleDots` donne les points à tirer dans la vue ; `gameHandles.ts` a les cas courants.
- `kind: "cards"` dans un champ montre un texte en cartes ; un schéma décrit chaque ligne (`game/cards/`).
- `setNodeIssues` signale une faute sur le node.

## Limites

- Un objet qui sert de sol est lu d'en haut : on marche sur sa surface la plus haute, jamais sous un pont ni dans une maison. Relier le terrain seul, et passer les bâtiments par un **Interactive Object** solide.
- Le sol lu couvre un carré centré sur l'origine : un petit terrain placé très loin perd en précision. *Cells per Side* règle la finesse.
- Pendant qu'on sculpte ou qu'on anime un sol relié, il est lu grossièrement ; il redevient précis un quart de seconde après.
- Sur un sol relié, le joueur s'arrête au bord. L'eau ne l'arrête pas : *Wades as Deep As* ne vaut que pour un Landscape.
- Un modèle sans os habillé par *Human* doit se tenir debout, bras écartés ou le long du corps, tourné vers +Z.
- Un Human coûte environ 0,2 à 0,3 ms par image, plus son Skin (environ 1 ms pour 20 000 sommets).
- Les gestes des jambes (s'asseoir, se baisser) attendent que le personnage s'arrête.
- Les textes à l'écran et les sons d'ambiance ne sont pas dans un export vidéo.
- La sauvegarde est dans le navigateur (`localStorage`), une par histoire.
- Deux Player dans un même graphe : tout le monde suit le premier, sauf fil contraire.
