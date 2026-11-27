Crée-moi une petite application web de chat très simple avec un LLM.
Commence par écrire un plan étape par étape dans le fichier plan.md, en anglais, encodage UTF-8. ON passera à l'implémentation selon ce plan étape par étape une fois que les questions les plus essentielles auront été tranchées.
Pose-moi les questions nécessaires en texte brut pour lever les doutes et faire les choix d'implémentation; n'utilise pas l'outil ask user questions qui n'est pas accessible au lecteur d'écran dans cette interface.
Fais-moi des suggestions et des propositions si tu juges que je passe à coté d'éléments essentiels.
Crée également le fichier CLAUDE.md avec les informations dont tu as besoin pour suivre ce projet.

# Objectifs

- Apprentissage de l'API Chat completion
- Expérimentation avec différents modèles et paramètres, en vue du développement éventuel d'applications spécifiques séparées pour une utilisation ou une autre
- Servir de base réutilisable pour créer d'autres applications plus avancées 

# Langage et bibliothèques 

- Serveur web Node.js + express
- markdown-it pour formater les messages
- Connexion WebSocket pour l'envoi/réception des messages depuis/vers le navigateur, avec reconnexion auto en cas de perte de communication

# Fonctionnalités

- Application de chat classique avec liste de discussions, liste des messages, zone de texte pour saisir le prompt, bouton d'envoi, choix des paramètres (modèle, etc.)
- Accessibilité accrue avec les lecteurs d'écran
- Paramètres généraux du serveur configurable dans un fichier: port, URL de base de l'endpoint, fichier contenant la clé API
- Externalisation des strings pour traduction. Prévoir des traductions en français et anglais; choix de la langue automatique selon en-têtes HTTP envoyés par le navigateur client, menu pour choisir la langue si elle est incorrectement détectée.

# Liste des messages

- Simple liste des messages avec des titres H2 "Votre message" / "Assistant" + date
- Pagination simple (liens première/précédente/suivante/dernière, affichage page actuelle / nb. pages). Masqué quand inutile. Nombre de messages par page configurable au niveau serveur, 20 par défaut.
- Messages formatés avec la bibliothèque markdown-it, si possible avec protection pour que "# titre" génère en fait un titre H3  au lieu d'un titre H1, "## titre" un H4 au lieu de H2, etc.
- Stockage JSON réutilisé après chaque réponse, renvoyer les réponses telles quelles sans filtrage aux tours suivants
- Après chaque message, affichage du nombre de tokens input/output/cache et coût de la requête, si les informations sont disponibles. Garder aussi ces informations quand on rouvre la discussion.
- Affichage aussi du nombre de tokens input/output/cache et coût totaux + taille du contexte / taille max, selon informations disponibles
- Affichage d'un message non stocké mais présentant les détails en cas d'erreur
- Génération d'un UUID session ID dès le premier message pour favoriser le cache
- Extra body configurable au niveau serveur, avec clé API séparée dans un fichier
- Ne pas faire de streaming si c'est problématique pour l'accessibilité
- Utiliser une  zone ARIA live pour indiquer que le message est envoyé et annoncer quand la réponse est terminée. Ne pas utiliser de zone ARIA live pour lire le contenu complet des messages.

## Zone de texte pour le prompt

- Simple zone de texte textarea
- Eventuellement raccourci Ctrl+Entrée pour envoyer le message à l'agent
- Bouton d'envoi, caché et remplacé par un bouton stop quand la requête est en cours
- Dans un deuxième temps, upload de fichier si faisable

## Paramètres (choix du modèle, etc.)

- Choix du modèle dans un dialogue présentant une page à part (voir plus loin)
- Choix du message système dans un dialogue présentant une page à part (voir plus loin)
- Choix de l'effort de raisonnement, si le modèle le permet
- Choix de la température et du nombre de tokens max à retourner, proposer des valeurs par défaut suggérés par le modèle si possible, ou sinon des valeurs raisonnables

## Liste des discussions

- Barre latérale rétractable avec bouton pour ouvrir une nouvelle discussion et liste des discussions
- Liste de discussion avec une liste de liens ou boutons simples rouvrant la discussion au clic; afficher le titre de la discussion et la date du dernier message pour chaque discussion.
- Pagination simple (première/précédente/suivante/dernière page), masquée quand inutile, nombre de discussions par page configurable au niveau serveur, par défaut 25
- Options dans un detail/summary: ouvrir, renommer, supprimer
- Tri par date du plus récent au plus ancien, selon date du dernier message
- Affichage du tutre de la discussion comme titre de la page et comme titre H1, au départ "Nouvelle discussion".

## Page choix du modèle

- Si possible, récupérer une liste des modèles disponibles via l'API, actualisée une seule fois par jour (délai configurable au niveau du serveur), réponse JSON stockée brute pour survivre au redémarrage de l'application
- Présenter chaque modèle, avec:
  - Son nom en H2 cliquable, permettant de le sélectionner pour l'utiliser dans la discussion
  - Ce qu'il sait prendre en charge en entrée et ce qu'il produit en sortie si l'information est disponible (texte, image, audio, vidéo, utilisation d'outils). 
  - Prix par million de tokens input/output/cache si l'information est donnée
- Masquer les modèles qui ne génèrent pas de texte
- Tri par défaut en ordre alphabétique du nom
- Option pour plus tard: tri par coût, filtrage par type d'entrée/sortie


# Choix du message système

- Dialogue permettant de choisir un message système parmi une liste
- possibilité de créer/modifier/supprimer des messages système, avec pour chaque message système son nom à afficher dans la liste et son contenu

# Informations
Pour le test, utiliser l'endpoint d'OpenRouter: https://openrouter.ai/api/v1/
et le modèle gratuit: OpenRouter/free
Envoyer des requêtes de test si nécessaire, par exemple pour vérifier le format des réponses, mais parcimonieusement, car le nombre de requêtes gratuites est limité à 50 par jour, et l'envoi en burst et le nombre de tokens sont aussi limités.
Utiliser la clé stockée dans le fichier openrouter.key. Attention, ne lis pas ce fichier toi-même.

# Questions ouvertes, besoin de conseils

- Node.js est-il un choix judicieux pour ce projet ? Mieux que PHP ? 
- Stockage des diverses informations: fichiers à plat, base SQLite, ou base de donnée complète, SQL ou NoSQL ?
- Prévoir plus tard des possibilités d'authentification d'utilisateurs, au cas où l'application serait déployée publiquement ? Avec chacun son API key ou une seule API key pour tout le monde ?
- Prévoir un readme.md et d'autres choses en vue d'une publication sur github ? utile ou complètement inutile vu qu'il existe déjà des tonnes de projets presque identiques à celui-ci ?

