@echo off
echo === 1. Deploiement des Edge Functions Supabase ===
cd /d C:\Users\badou\creation_cauZon\cauZon__utulisateur\frontend
call supabase functions deploy feexpay-webhook --remote=wdipnxewpmhdksrlisix --no-verify-jwt --yes
call supabase functions deploy feexpay-payout --remote=wdipnxewpmhdksrlisix --no-verify-jwt --yes
call supabase functions deploy r2-signed-url --remote=wdipnxewpmhdksrlisix --no-verify-jwt --yes

echo === 2. Sauvegarde sur GitHub ===
cd /d C:\Users\badou\creation_cauZon
git add .
set /p msg="Message du commit : "
git commit -m "%msg%"
git push origin main

echo === Termine ! ===
pause