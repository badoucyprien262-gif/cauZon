# RUNBOOK DE DÉPLOIEMENT — cauZon

Guide de référence unique pour reconnecter un nouveau PC, vérifier le code, déployer les Edge Functions Supabase, pousser vers GitHub / Vercel et publier les mises à jour mobiles APK / OTA.

Toutes les commandes ci-dessous sont compatibles Windows Invite de commandes (cmd.exe) : UNE commande par ligne, prêtes à copier-coller directement.

---

## 1. Identifiants & Cibles

- Dépôt GitHub : https://github.com/badoucyprien262-gif/cauZon.git
- Branche de déploiement : main (alimente automatiquement Vercel)
- PWA utilisateur en ligne : https://app.cauzon.ci
- Site vitrine & manifeste APK : https://cauzon.ci (manifeste https://cauzon.ci/version.json)
- Projet Supabase distant : wdipnxewpmhdksrlisix
- Compte Expo / EAS : cyprien45
- Projet Expo / EAS : @cyprien45/cauzon
- EAS Project ID : 8bf68898-d1e1-4a72-9317-827af406386f
- EAS Updates URL : https://u.expo.dev/8bf68898-d1e1-4a72-9317-827af406386f
- Distribution APK : GitHub Releases (tag cauZon_APK_Testeurs, asset cauzon-latest.apk — ne jamais commiter de gros fichiers .apk dans l'arbre Git normal)
- Lien APK direct utilisé par l'auto-updater Android : https://github.com/badoucyprien262-gif/cauZon/releases/download/cauZon_APK_Testeurs/cauzon-latest.apk

Chemins locaux de référence :
- Racine du dépôt : C:\Users\badou\creation_cauZon
- Frontend utilisateur (Expo PWA + APK + Supabase) : C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
- Interface administrateur (Vite + React) : C:\Users\badou\creation_cauZon\administrateur_cauZon
- Site vitrine & version.json : C:\Users\badou\creation_cauZon\Dossier du site internet
- Script raccourci : C:\Users\badou\creation_cauZon\deploy.bat

---

## 2. Reconnexion sur un nouveau PC

Cloner le dépôt et configurer l'identité Git :

git clone https://github.com/badoucyprien262-gif/cauZon.git C:\Users\badou\creation_cauZon
cd /d C:\Users\badou\creation_cauZon
git config --global user.name "Cyprien Badou"
git config --global user.email "badoucyprien262@gmail.com"
git branch -M main

Installer les dépendances Node (Frontend et Admin) :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
npm install
cd /d C:\Users\badou\creation_cauZon\administrateur_cauZon
npm install

Installer EAS CLI et se connecter au compte Expo cyprien45 :

npm install -g eas-cli
cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
eas logout
eas login
eas whoami

Liaison EAS (à lancer uniquement si la liaison projet/OTA doit être réinitialisée ; normalement déjà liée à @cyprien45/cauzon / 8bf68898-d1e1-4a72-9317-827af406386f dans app.json) :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
eas init
eas update:configure

Connexion Supabase CLI (si premier déploiement sur ce PC) :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
supabase login
supabase link --project-ref wdipnxewpmhdksrlisix

---

## 3. Vérifications TypeScript (Frontend et Admin)

Frontend utilisateur :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
npx tsc --noEmit

Interface administrateur (vérification stricte + build Vite) :

cd /d C:\Users\badou\creation_cauZon\administrateur_cauZon
npx tsc -p tsconfig.app.json --noEmit && npx tsc -p tsconfig.node.json --noEmit && npm run build

---

## 4. Déploiement Edge Functions Supabase (wdipnxewpmhdksrlisix)

Déploiement manuel des Edge Functions principales (depuis le dossier frontend) :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
supabase functions deploy feexpay-webhook --remote=wdipnxewpmhdksrlisix --no-verify-jwt --yes
supabase functions deploy feexpay-payout --remote=wdipnxewpmhdksrlisix --no-verify-jwt --yes
supabase functions deploy r2-signed-url --remote=wdipnxewpmhdksrlisix --no-verify-jwt --yes

Rappel du script raccourci deploy.bat :
- Emplacement : C:\Users\badou\creation_cauZon\deploy.bat
- Quand l'utiliser : couvre en un double-clic le déploiement des 3 Edge Functions (feexpay-webhook, feexpay-payout, r2-signed-url) suivi du git add, git commit et git push origin main, lorsqu'il n'y a ni migration SQL à exécuter ni build APK à lancer.
- Pour le lancer depuis cmd.exe :

C:\Users\badou\creation_cauZon\deploy.bat

---

## 5. Push GitHub vers Vercel

Tout push sur la branche main déclenche automatiquement le redéploiement Vercel :

cd /d C:\Users\badou\creation_cauZon
git status
git add .
git commit -m "chore: resume court des modifications"
git push origin main

---

## 6. Mise à jour en ligne de la PWA (https://app.cauzon.ci)

La PWA utilisateur est générée depuis cauZon__utulisateur\frontend par npm run build (qui lance expo export --platform web && node scripts/post-export-web.js). Le script post-export-web.js versionne automatiquement dist/sw.js à chaque build pour purger les anciens caches du navigateur sans toucher à IndexedDB ni aux couvertures.

Vérifier TypeScript, générer le build PWA localement et déployer en ligne via GitHub -> Vercel :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
npx tsc --noEmit
npm run build
cd /d C:\Users\badou\creation_cauZon
git add .
git commit -m "feat: mise a jour PWA cauZon"
git push origin main

Déploiement direct optionnel de la PWA via Vercel CLI (sans attendre le hook GitHub) :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
npx vercel --prod

Note Admin & Site vitrine : tout git push origin main redéploie aussi automatiquement l'interface administrateur (administrateur_cauZon) et le site vitrine (Dossier du site internet, y compris https://cauzon.ci/version.json) sur Vercel.

---

## 7. Mise à jour en ligne de l'APK (OTA & Nouvel APK natif)

L'application Android intègre deux mécanismes complémentaires dans src/services/serviceMiseAJour.ts :
- Volet OTA (expo-updates) : met à jour automatiquement en arrière-plan tous les APK déjà installés pour tout changement JS / UI / logique.
- Volet APK natif (https://cauzon.ci/version.json) : propose automatiquement le téléchargement et l'installation du nouvel APK dans l'application dès que latestVersionCode augmente.

### Cas A : Mise à jour en ligne rapide JS / UI des APK déjà installés (OTA)
Utilisable quand seules des vues React Native, styles, textes ou logique TypeScript changent (sans dépendance native ni changement de version/config native) :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
npx tsc --noEmit
npx eas update --branch preview --message "resume court de la mise a jour"

Si des APK tournent sur le canal production :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
npx eas update --branch production --message "resume court de la mise a jour"

### Cas B : Rebuild et publication en ligne d'un nouvel APK natif
Indispensable dès qu'une modification touche :
- une dépendance native ou un plugin Expo dans package.json / app.json,
- l'icône, l'adaptiveIcon ou le splash screen,
- les permissions Android, intentFilters ou google-services.json,
- la version de l'application (version, versionCode, runtimeVersion),
- le projectId, updates.url ou le compte Expo owner.

Étapes complètes de mise à jour de l'APK en ligne :
1. Incrémenter expo.version (ex: 1.0.2) et expo.android.versionCode (ex: 3) dans C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend\app.json.
2. Vérifier TypeScript et lancer le build APK sur EAS :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
npx tsc --noEmit
npx eas build -p android --profile preview

3. Télécharger le fichier .apk généré par EAS, le renommer cauzon-latest.apk, puis remplacer l'asset dans la Release GitHub cauZon_APK_Testeurs (https://github.com/badoucyprien262-gif/cauZon/releases) — ne pas commiter de fichier .apk dans l'arbre Git normal.
   Si GitHub CLI (gh) est installé sur le PC, tu peux téléverser l'APK directement depuis cmd.exe :

gh release upload cauZon_APK_Testeurs C:\chemin\vers\cauzon-latest.apk --repo badoucyprien262-gif/cauZon --clobber

4. Mettre à jour C:\Users\badou\creation_cauZon\Dossier du site internet\version.json (latestVersion, latestVersionCode, minSupportedVersionCode si mise à jour obligatoire, releaseNotes et apkUrl pointant vers https://github.com/badoucyprien262-gif/cauZon/releases/download/cauZon_APK_Testeurs/cauzon-latest.apk).
5. Pousser app.json et version.json sur main afin que https://cauzon.ci/version.json déclenche la mise à jour en ligne sur tous les téléphones Android :

cd /d C:\Users\badou\creation_cauZon
git add .
git commit -m "release: nouvel APK cauZon et mise a jour version.json"
git push origin main

---

## 8. Dépannage rapide : Entity Not Authorized

Si eas build ou eas update échoue avec l'erreur Entity Not Authorized :

1. Vérifier le compte Expo connecté sur le PC (doit afficher cyprien45) :

eas whoami

2. Si un autre compte est connecté, se reconnecter avec cyprien45 :

eas logout
eas login
eas whoami

3. Vérifier dans C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend\app.json les 3 champs suivants :
   - owner doit être exactement : "cyprien45"
   - extra.eas.projectId doit être exactement : "8bf68898-d1e1-4a72-9317-827af406386f"
   - updates.url doit être exactement : "https://u.expo.dev/8bf68898-d1e1-4a72-9317-827af406386f"

4. Si app.json contenait encore un ancien projectId ou un ancien owner :
   - Corriger owner sur "cyprien45", supprimer l'ancien extra.eas.projectId et l'ancien updates.url, puis exécuter :

cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
eas init
eas update:configure

5. Relancer ensuite la commande eas update ou eas build, puis commiter app.json sur main.
