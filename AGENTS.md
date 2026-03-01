# Modragor Agent Rituals

Ce fichier définit les règles d'exécution des agents sur Modragor.

## Mission

Implémenter les user stories de `prd.json` en respectant strictement:
- le contrat de données (`model.json`)
- les machines d'états (`states.json`)
- les rituels de qualité Nexus + Modragor

## Workflow Obligatoire

1. Lancer le pre-flight avant toute implémentation.
2. Traiter une seule user story par itération.
3. Respecter `touches` (entités impactées) et `transition` (Machine.event) de la story.
4. Exécuter les validations et tests.
5. Mettre à jour le statut PRD uniquement si tous les checks passent.

## Gates Non-Négociables

- `./scripts/validate.sh` doit passer.
- `./scripts/preflight.sh` doit passer (drift check inclus).
- Tests de transition: happy path + guard violations + transitions interdites.
- Tests d'intégrité relationnelle: FK, cascades, compositions.
- Couverture cible: > 80% sur le périmètre modifié.

## Rituels Git

- Convention de commit: `type(scope): message`
- Types autorisés: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`
- Commits atomiques, un scope clair par story.
- Aucun secret, token, clé API, ou `.env` en commit.

## Sécurité et Qualité

- Revue OWASP Top 10 sur les changements exposés.
- Logs structurés avec niveaux: `info`, `debug`, `warn`, `error`.
- Jamais de transition non modélisée contournant `states.json`.
- Jamais de divergence silencieuse du code vis-à-vis de `model.json`.

## Gestion des Statuts PRD

- `pending`: pas commencé
- `in_progress`: en cours
- `done` / `complete`: terminé et vérifié
- `blocked`: bloqué (ajouter `blocked_reason`)

## Sortie d'itération

Chaque itération doit produire:
- un diff exécutable et testé
- une mise à jour de `prd.json` (si réussite)
- une entrée de progression (dans `progress.txt` du projet cible)
