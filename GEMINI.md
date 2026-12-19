---
description: Règles permanentes du projet cauZon (chemins locaux, vérifications TypeScript et section finale Déploiement & Actions manuelles)
---

# Règles permanentes — projet cauZon

## Chemins locaux du dépôt
- Racine du dépôt Git : `C:\Users\badou\creation_cauZon`
- Frontend utilisateur (Expo + Supabase CLI / Edge Functions / Migrations) : `C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend`
- Interface administrateur (Vite + React) : `C:\Users\badou\creation_cauZon\administrateur_cauZon`
- Script raccourci racine : `C:\Users\badou\creation_cauZon\deploy.bat`
- Projet Supabase distant : `wdipnxewpmhdksrlisix`

## Vérifications TypeScript obligatoires
- Exécuter soi-même les vérifications TypeScript (`tsc --noEmit`) sur les cibles modifiées avant de conclure toute tâche impliquant du code — ne jamais demander à l'utilisateur de deviner si le code compile.

## Section finale obligatoire : « Déploiement & Actions manuelles »
À la fin de CHAQUE réponse impliquant des modifications de code, d'Edge Functions, de SQL, d'interface, de configuration ou de mobile, ajouter obligatoirement une section finale intitulée « Déploiement & Actions manuelles ».

Contraintes de format strictes :
- Commandes compatibles Windows Invite de commandes (`cmd.exe`) : UNE commande par ligne, SANS backticks (`), SANS saut de ligne cassé.
- Filtrer UNIQUEMENT sur les blocs réellement concernés par la tâche du tour (ne pas afficher les blocs non concernés).
- Ne jamais sauter cette section.

Blocs autorisés (selon ce qui a été touché dans le tour) :

1. **SQL (Supabase wdipnxewpmhdksrlisix)** :
   - Nom exact du fichier `.sql` à exécuter en premier dans le SQL Editor (ou bloc SQL court prêt à copier-coller), sinon indiquer « Aucun SQL à exécuter ».

2. **Edge Functions** *(uniquement celles modifiées dans le tour)* :
   - `cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend`
   - `supabase functions deploy <nom> --remote=wdipnxewpmhdksrlisix --no-verify-jwt --yes`

3. **Vérifications & Builds** *(uniquement les cibles touchées)* :
   - Frontend :
     - `cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend`
     - `npx tsc --noEmit`
   - Admin :
     - `cd /d C:\Users\badou\creation_cauZon\administrateur_cauZon`
     - `npx tsc -p tsconfig.app.json --noEmit && npx tsc -p tsconfig.node.json --noEmit && npm run build`

4. **GitHub -> Vercel** *(toujours si des fichiers ont changé)* :
   - `cd /d C:\Users\badou\creation_cauZon`
   - `git add .`
   - `git commit -m "<type>: <résumé court>"`
   - `git push origin main`

5. **Mobile APK / OTA** *(uniquement si le frontend Expo est touché)* :
   - Mise à jour rapide JS/UI : `npx eas update --branch preview --message "<résumé court>"`
   - Nouvel APK (dépendance native, icône, config/version) : `npx eas build -p android --profile preview`

6. **Raccourci** :
   - Rappeler que `C:\Users\badou\creation_cauZon\deploy.bat` couvre le déploiement des Edge Functions + push GitHub quand il n'y a ni SQL ni build APK.
