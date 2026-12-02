# Salo & Samu

## Desarrollo local

1. Copia `.env.example` como `.env` y completa `VITE_SUPABASE_URL` y `VITE_SUPABASE_PUBLISHABLE_KEY`.
2. Ejecuta `npm ci` y luego `npm run dev`.

## Publicación en GitHub Pages

1. En GitHub, configura **Settings → Pages → Build and deployment → GitHub Actions**.
2. En **Settings → Secrets and variables → Actions → Variables**, crea las variables `VITE_SUPABASE_URL` y `VITE_SUPABASE_PUBLISHABLE_KEY` con los valores del proyecto Supabase.
3. Publica los cambios en la rama `main` o ejecuta manualmente el workflow **Deploy to GitHub Pages**.

La URL y la clave publishable no son secretas y se incluyen en el JavaScript del navegador por diseño. No agregues claves `service_role` ni códigos de acceso al cliente o al repositorio; el acceso a los datos se protege con RLS y la Edge Function.
