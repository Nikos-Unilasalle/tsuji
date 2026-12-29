# Moteur de jeu : bilan et proposition

État étudié : branche `game-engine`, commit `22fdf02`. Rien n'est modifié dans le code.

## En bref

Le reproche est fondé, et il se mesure. Dans la démo Islande, **69 fils arrivent sur des nodes Game, et les 69 disent la même chose : « cette forme est celle de cet objet »**. Aucun fil ne porte une règle du jeu. Le jeu est écrit dans un script de 1 085 lignes, qui agit sur les nodes en les appelant par leur nom.

Proposition : le jeu passe par des fils visibles, le terrain par le node Terrain et des calques à peindre, les objets par des modèles. Les gros nodes Game deviennent de petits nodes utiles aussi hors du jeu, livrés assemblés dans des groupes que l'on peut ouvrir. Kitbash disparaît.

Le moment est bon : aucun node `game/` n'existe sur `main`. On peut changer sans casser les projets faits avec `main`. Seuls les projets commencés sur cette branche sont concernés.

## 1. Ce qui ne va pas

### Les fils sont contournés de trois façons

| Mécanisme | Où | Effet |
|---|---|---|
| Liaison automatique invisible | `autoWiring.ts` (`auto`, `provides`) | Sol, ciel, joueur, solides et écho se relient sans que le graphe le montre |
| Commande par nom | `drivenParams.ts` | La Story règle `sky.hour` ou `porte.visible`. Dans l'île : 123 ordres, 60 réglages différents. Deux nodes du même nom bougent ensemble |
| État global | `findStory`, `playerHands`, `pushPlayer` | Un objet parle au joueur ou à l'histoire sans aucune entrée ni sortie |

La liaison automatique partait d'une bonne intention : éviter vingt câbles vers le même sol. Mais elle cache le câble au lieu de le poser pour l'utilisateur.

### Le contenu est du texte dans des nodes

Le paysage (109 lignes), les zones (37), les objets à ramasser (12) et l'histoire (1 085) sont des listes écrites dans un réglage. On ne peut ni brancher un nombre sur une ligne, ni l'animer, ni la réutiliser.

### Les nodes sont des jeux tout faits

- **Player** exécute en interne six nodes : Move Input, Player Look, Capsule Controller, Follow Camera, Person et parfois Story. On ne peut ni les ouvrir, ni en remplacer un. Une voiture, un vaisseau ou un personnage vu de dessus sont hors de portée.
- **Interactive Object** mêle placement au sol, détection, touche E, ramassage, portage, son, condition et histoire.
- **Moves When Unseen**, **Echo Pulse** et **Circling Birds** viennent du scénario islandais, pas d'un besoin général.

### Ils refont ce que Tsuji a déjà

| Node Game | Existe déjà |
|---|---|
| Landscape | Terrain (sculpture), Topography Texture Mix, Texture Mix |
| Scatter on Landscape | Scatter on Surface + Instance on Points |
| Wild Grass & Flowers | Grass Field, qui a déjà une entrée *Density Map* |
| Water Surface | Stylized Water |
| Plume, Rain/Snow/Ash | la famille Particles |
| Conditions en texte | Compare, Boolean Logic, Gate, Toggle, Trigger, variables |

### Ce qui est bon et doit rester

- Le ciel et la lumière : c'est ce qui tient le mieux à l'écran.
- Les Timelines d'objet, leurs séquences et leurs fondus : déjà génériques.
- Orbit Camera, Animation Clip, Quadruped Motion : utiles sans jeu.
- La lecture de n'importe quel objet comme sol (`groundField.ts`).
- La fenêtre Play, et la Story pour ce qu'elle fait bien : dialogues, choix, journal.

## 2. Principes proposés

1. **Ce qui agit passe par un fil.** Plus de commande par nom, plus d'état global.
2. **Le confort pose de vrais fils.** Déposer un Player dans une scène qui a un Terrain crée le câble, visible et supprimable.
3. **Un node = une fonction**, rangée dans sa vraie catégorie. Game ne garde que ce qui n'a de sens que dans un jeu.
4. **Le tout-fait est un groupe**, jamais une boîte noire.
5. **Test d'entrée** : un node n'est accepté que s'il sert dans au moins trois genres de projet différents.

## 3. Les nodes

### À créer (4)

| Node | Entrées → sorties | Sert aussi à |
|---|---|---|
| **Trigger Zone** | objet ou points, cible, forme (sphère, boîte, champ d'une caméra) → *Inside, Enter, Leave, Distance, Index* | installation interactive, son spatial, déclencher quand on regarde |
| **Attach** | objet, parent (matrice), *Attach, Release* → objet, *Held* | porter, monter à bord, accrocher |
| **Snap to Surface** | points ou matrice, surface → matrice, normale, hauteur | poser quoi que ce soit sur un relief |
| **Counter** | *Add, Subtract, Reset, Step* → valeur, *Changed*, limites au choix | score, clés, étapes |

**Fait** : Trigger Zone, Counter, et les prises `in` / `out` de la Story, avec la démo *The Garden Door*. Player est un groupe à ouvrir, relié par de vrais fils posés au dépôt. Attach est fait aussi, avec une sortie *Right Hand* au Player. Snap to Surface est fait. L'ancien Player (*One Block*) a été retiré au ménage final ; s'accroupir, porter à deux mains et être lancé par un geyser ont été abandonnés avec lui. La sauvegarde du Counter n'est pas faite.

*Interact* n'est pas un node : c'est un groupe tout fait, Trigger Zone + touche + Gate + texte.

Les événements restent des valeurs 0/1, comme *Trigger* aujourd'hui : aucun nouveau type de câble.

### À transformer

| Aujourd'hui | Demain |
|---|---|
| Player | groupe à ouvrir : Move Input → Player Look → Capsule Controller → corps → Follow Camera |
| Interactive Object | groupe : Trigger Zone → groupe Interact → ce que l'on veut |
| Interaction Zones, Pickups | Trigger Zone sur une liste de points |
| Moves When Unseen | Trigger Zone (champ de la caméra) → Gate → mouvement |
| Landscape | **Terrain** (section 4) |
| Scatter on Landscape | Scatter on Surface, avec *Mask*, pente et hauteur |
| Place on Ground | Snap to Surface |
| Wild Grass & Flowers | gardé, avec deux entrées de masque |
| Water Surface ; River, Fall & Lava | Water Surface gardée, reliée par des fils ; un matériau d'écoulement sur une courbe |
| Plume, Weather, Birds | réglages prêts à l'emploi de Particles et Flock |
| Living Sky | reste entier, rangé dans Lighting |
| Story | garde son script complet ; agit seulement par ses entrées et ses sorties (voir plus bas) |
| Triggers to Events, Story Value | supprimés : la Story a ses propres entrées et sorties |
| Echo Pulse | supprimé ; l'île le refait avec une sphère animée et Trigger Zone |
| Tile Board | gardé tel quel pour l'instant. Très spécialisé, mais autonome |

### Exemple : une porte à clé

```
Trigger Zone (clé) ─ Enter ─► Counter ─ Value ─► Compare (> 0) ─┐
Trigger Zone (porte) ─ Inside ─► Interact (groupe) ─ Pressed ────────────┴► Gate ─► Timeline « porte » : Play
```

Aujourd'hui, ces règles sont écrites dans les cases *Then* et *Reacts Only If*, invisibles sur le graphe.

### La Story : un récit entier, sans télécommande

Le script garde tout ce qui raconte : scènes, conditions, choix, attentes, calculs, sauvegarde. Seule change sa façon d'agir sur la scène.

| Aujourd'hui | Demain |
|---|---|
| `when event puits` : écoute un objet par son nom | `in puits` crée une entrée *puits* sur le node ; `when puits` la lit |
| `tween sky.hour 21 8`, `set porte.visible 0` | `out soir 0` crée une sortie *soir* ; `tween soir 1 8` la fait évoluer |
| `link lampe.glow allumee * 2` | un fil de la sortie *allumee* vers la lampe, avec un node Math au besoin |
| `var pieces 0`, variable interne | inchangé : elle reste interne. Pour la montrer au graphe, la déclarer avec `out` |

```
in maison
in lanterne_prise
out soir 0
var pieces 0

== arrivee
when maison
say Sigrún: Prends la lanterne, la nuit vient.
until lanterne_prise
add pieces 1
tween soir 1 8
```

- **Tout passe par des fils.** Aucune variable de la Story n'est lisible de l'extérieur par son nom, et la Story ne lit pas les nodes Set Variable. Entre deux groupes, la valeur passe par les entrées et sorties des groupes.
- **Une sortie peut tout conduire** : *soir* va à l'heure du ciel, aux fenêtres et à la musique, chacun avec sa propre courbe. Les 60 réglages actuels ne font donc pas 60 sorties.
- **La logique va où elle se lit le mieux** : dans le script si elle fait partie du récit, avec Compare, Boolean Logic et Gate si c'est un mécanisme.
- **Renommer ou retirer** un `in` ou un `out` déjà relié : le fil orphelin doit être signalé, pas supprimé en silence.

## 4. Le terrain

**Fait** : calques à peindre, règles automatiques, une texture et un masque par calque, mélange dans le matériau ; Scatter on Surface lit masque, pente, hauteur et écart ; démo *The Painted Valley*. Jusqu'à six entrées *Curve* creusent une rivière, aplanissent un chemin ou lèvent une digue, et posent leur calque. **Reste** : 512 cellules, dont rien n'a encore eu besoin. Les objets semés sont solides (*Solid Things* du Player).

Un seul node **Terrain**, celui qui existe, agrandi. Il sait déjà sculpter (neuf outils) et recevoir une *Height Map*.

**Peinture par calques**

- Entrées *Layer 1, 2, 3…* qui grandissent à mesure qu'on branche : une texture, avec sa couleur et sa répétition.
- Un pinceau par calque dans la vue 3D, avec le moteur de peinture déjà écrit pour Texture Mix.
- Départ automatique selon la pente et la hauteur (celui de Topography Texture Mix), puis retouche à la main.
- Une sortie **Mask** par calque. C'est elle qui rend le terrain générique : le masque « herbe » va dans Grass Field, « forêt » dans Scatter, « boue » dans la vitesse du joueur.

**Relief par des nodes**

- Bruit, îles et montagnes : textures de Tsuji dans *Height Map*.
- Chemins et rivières : une entrée *Curves* qui creuse ou aplanit le long d'une courbe dessinée.

**Travail technique à prévoir**

| Manque actuel | Nécessaire |
|---|---|
| 256 cellules de côté au plus | 512 au moins : l'île en utilise 512 pour 640 m. Reprendre le niveau de détail de Landscape |
| Texture Mix fond tous les calques dans une image de 2 048 px au plus, soit 31 cm par pixel sur l'île : flou de près | mélanger les calques dans le matériau ; seuls les masques sont des images |
| *Splat Map* range les trois premiers calques dans rouge, vert et bleu ; les suivants n'y sont pas | un masque par calque, sans limite de trois |
| Scatter on Surface ne connaît que nombre et graine | masque, pente, hauteur, espacement |

## 5. Kitbash

Suppression complète, mais **en dernier** : 96 nodes en dépendent dans cinq démos (Islande 71, Gone Fishing 12, Snow at Noon 8, The Mill 3, Character in Sequences 2), plus la lanterne de *New game*. Les outils `tools/gen_*.py` et les tests sont à revoir aussi. Le code de Cave Tunnel, dans le même fichier, est à déplacer.

Remplaçants : modèles glTF ; Primitives et Merge pour les formes simples ; Hex Grid pour les orgues basaltiques.

**Fait.** Les objets de *Gone Fishing* et *Snow at Noon* sont taillés par `tools/models/pieces.py` (Blender), avec de vraies matières ; *Character in Sequences* est joué par Simon ; *The Mill* et l'ancienne Islande ont été retirées. Cave Tunnel vit dans `src/shared/game/tunnel.ts`.

## 6. L'île : quatre lieux

| Lieu | Ce qu'on y fait | Ce que ça montre |
|---|---|---|
| **Plage de la baleine** (arrivée) | découvrir le squelette, comme aujourd'hui | Trigger Zone, Story |
| **Maison de tourbe** | parler, prendre la lanterne | Interact, Attach, choix |
| **Épave d'avion** | trouver la pièce manquante ; un troll bouge quand on ne le regarde pas | Trigger Zone en champ de caméra, Counter |
| **Phare** | poser la pièce, allumer | Compare, Gate, Timeline |

Église, voiture et reste du récit : retirés. La version actuelle reste dans Git.

| Source | Objets |
|---|---|
| **Gardé tel quel** | la baleine : même forme, même place, même texte. Kitbash disparaissant, elle est convertie en Frozen Geometry, enregistrée dans le projet |
| **À télécharger**, licence CC0 | rochers, clôture, table, lanterne |
| **À générer** avec Tripo | maison, épave, phare, troll |

- Packs à essayer d'abord : [Nature Kit](https://kenney.nl/assets/nature-kit) et [Survival Kit](https://kenney.nl/assets/survival-kit) de Kenney, [Stylized Nature MegaKit](https://quaternius.com/packs/stylizednaturemegakit.html) de Quaternius (une partie est payante). Contenu exact à vérifier.
- Coût Tripo : 4 modèles à 20 crédits, soit environ **80 crédits**, d'après le tarif mesuré en octobre. Solde non vérifié. Un seul modèle d'essai avant les autres.
- Unité de style : palette et matériau accordés à ceux de la baleine, puisqu'elle ne change pas.

**Fait** : le terrain et la plage de la baleine, démo *The Island* (`python3 tools/gen_island.py`), à côté de l'ancienne tant que le reste manque. Île de 320 m en 256 cellules : assez fin pour marcher, les 512 cellules n'ont pas été nécessaires. Six calques, falaises en deux étages, aiguilles en mer, piste praticable jusqu'aux trois lieux, dont le sol est prêt. La baleine est une Frozen Geometry (`tools/island/whale.json`). **Changement au plan** : *Water Surface* et *Wild Grass & Flowers* restent, pour leur rendu ; *Wild Grass & Flowers* a gagné deux entrées de masque, tout y passe donc par des fils. Les trois lieux sont posés : maison, épave et phare, modèles Tripo de 20 crédits chacun (`tools/island/README.md`), solides. Première quête faite : trouver la lentille dans l'épave, la poser, allumer le phare ; tout par des fils, la Story n'ayant que trois sorties (*touched*, *lit*, *evening*). Pierres, galets et bois flotté sont taillés par `tools/island/shapes.py` : ni modèle à télécharger, ni Kitbash. La maison est habitée : on frappe, Sigrún sort, parle, et donne sa lanterne, qui pend de la main de Simon et s'allume le soir. Le troll est là : un rocher près de l'épave, qui suit le joueur dès qu'on ne le regarde plus, une fois la lentille prise. Aucun node nouveau : Trigger Zone en champ de caméra, deux Integrate et des formules. **L'île est complète.**

## 7. Ordre de travail

| Étape | Contenu | Terminée quand |
|---|---|---|
| **1. Terrain** | calques peints, masques, courbes, 512 cellules ; Scatter et Grass Field lisent les masques | on compose une île entière sans écrire une ligne |
| **2. Fils** | vrais câbles posés au dépôt ; les quatre nodes ; Player en groupe ; entrées et sorties de la Story | la porte à clé marche, et tout se voit sur le graphe |
| **3. Preuve** | trois petits jeux très différents : plateforme de côté, voiture, visite d'exposition | aucun n'a demandé de node spécial |
| **4. Île** | quatre lieux : modèles, terrain repeint, jeu recâblé | plus aucun Kitbash ni ordre par nom |
| **5. Ménage** | autres démos converties (*Snow at Noon* et *Gone Fishing* conservées) ; Kitbash, Landscape et anciens nodes supprimés ; guide réécrit | plus aucune référence, tests verts |

**Étape 3 faite** (après l'île, finalement) : *Hill Race* et *The Night Gallery*, course et exposition. Aucun node n'a été ajouté pour elles, et aucune n'a de Story ; *Follow Camera* y a gagné sa case *First Person*. Une plateforme de côté, *Star Roofs*, a prouvé la même chose puis a été retirée : trop grossière pour la collection. **Règle retenue** : pas de démo en formes simples, même pour l'exemple ; de vrais modèles, des matières photographiées, des détails. *Snow at Noon* et *Gone Fishing* restent, avec des personnages modelés. `src/shared/graph/smallGames.test.ts` joue les deux jeux au clavier jusqu'à la fin.

**Étape 5 faite.** Retirés : Kitbash, Landscape, Scatter on Landscape, Place on Ground, Player (One Block), Character Behavior, Interactive Object, Interaction Zones, Pickups, Moves When Unseen, Echo Pulse, Triggers to Events, Story Value ; les démos *What the Stones Keep* et *The Mill*. Tout reste dans Git. *The Painted Valley*, *The Garden Door* et *New game* ont été refaits avec des matières photographiées, des arbres et les entrées *Curves*. Un projet qui utilisait un de ces nodes ne le retrouvera pas.

**Décision 4 appliquée.** La Story n'agit plus que par ses prises : `set sky.hour`, `link` et les événements nommés d'un autre node ont disparu, avec le mécanisme qui les portait. Tile Board dit tout par des sorties, dont une par ligne de *What Happens*. *Snow at Noon* n'a plus qu'un `out night`, dont cinq formules tirent la lumière, le ciel et la neige. Gardés par nom : jouer un Timeline (`play porte`), et les repères d'un Timeline qui parlent à la Story.

**Counter et rangement : faits.** Un Counter est gardé avec la partie qu'une Story enregistre (`src/shared/graph/savedValues.ts`), sauf si l'on décoche la case. Living Sky est dans *Lighting* ; Plume, Rain/Snow/Ash et Circling Birds dans *Particles*. **Changement au plan** : ces trois-là restent des nodes, au lieu de devenir des réglages de Particles et de Flock. Ils n'ont pas de simulation : la place de chaque bouffée, flocon ou oiseau est une formule du temps, calculée par la carte graphique (seule la dérive de la neige au vent s'additionne). On peut donc déplacer la tête de lecture sans rejouer depuis le début, ce que Particle Emitter et Flock ne savent pas faire. Leur description renvoie aux deux autres. Le type enregistré dans les projets ne change pas.

**Plus rien ne reste au plan.** À envisager : enregistrer aussi les autres mémoires (Integrate, Tile Board).

L'étape 3 vient avant l'île exprès : si les nodes ne tiennent pas sur trois genres, mieux vaut le savoir avant de tout convertir.

**Principal risque** : une Story aux trop nombreuses entrées et sorties. Parade : un groupe par lieu, et peu de sorties, qui conduisent chacune plusieurs réglages.

## 8. Décisions

**Prises**

1. La Story garde un script capable de mener un récit entier, avec variables et logique.
2. L'île se réduit à trois lieux, plus la baleine telle quelle.
3. Player devient un groupe.
4. La Story agit par ses sorties seulement : la commande par nom (`set sky.hour`) disparaît, les variables restent internes.

**À confirmer**

- Les quatre modèles Tripo et ceux des packs vont dans `public/demos/`, malgré le choix d'octobre (démos sans fichiers externes). `viseme_head.glb` y est déjà (2,9 Mo).
