# Bunker Notas

Aplicación de notas **Local-First** y **Zero-Knowledge** con cifrado client-side (`AES-256` con `PBKDF2`), biometría/PIN, notas de voz e imágenes cifradas, recordatorios locales, backups cifrados en Google Drive (`appDataFolder`) y asistente de IA BYOK.

Para ver la arquitectura completa, decisiones técnicas y hoja de ruta, revisá [ROADMAP.md](ROADMAP.md).

---

## Requisitos

- **Node.js** 20+
- **npm** (este proyecto usa `npm` exclusivamente; no usar `yarn` ni `pnpm`)

---

## 1. Correr la app en Web

Desde la raíz del repositorio:

```bash
cd frontend
npm install
npm run web
```

Esto levanta el servidor de Expo Web (`expo start --web`) y te da la URL local en terminal (por defecto `http://localhost:8081`). También podés apretar `w` si iniciás con `npm start`.

> **Nota sobre Web:** en navegador, la base de datos corre con WatermelonDB (`LokiJSAdapter` + IndexedDB) y las credenciales/PIN usan `localStorage` como fallback. La biometría nativa, las notificaciones locales y el Keychain por hardware solo están activos en Android/iOS.

---

## 2. Correr Tests y Chequeo de Tipos

Siempre dentro de `frontend/`:

```bash
cd frontend

# Suite completa de Jest
npm test

# Tests sin coverage (más rápido)
npx jest --no-coverage

# Chequeo estricto de TypeScript
npx tsc --noEmit
```

---

## 3. Generar la APK (Android)

**No se generan builds locales** (`eas build` ni Gradle local). La APK standalone se compila automáticamente en **GitHub Actions** usando el workflow `.github/workflows/build-android-debug.yml`.

### Opción A: Push a `main` (o `test_share`)

Cuando hacés push a `main` (o `test_share`), GitHub Actions dispara el build automáticamente:

```bash
git add .
git commit -m "feat: tu cambio"
git push origin main
```

> **Tip — Pushear SIN generar la APK:** si todavía estás haciendo cambios intermedios y no querés gastar un build, agregá `[skip ci]` al mensaje del commit:
> ```bash
> git commit -m "fix: ajuste intermedio [skip ci]"
> git push origin main
> ```

### Opción B: Ejecución manual

1. Entrá al repositorio en GitHub → pestaña **Actions**.
2. Seleccioná el workflow **Build Android APK (Standalone)**.
3. Hacé click en **Run workflow**, elegí la rama (ej. `main`) y confirmá.

### Cómo descargar la APK generada

1. En GitHub, andá a la pestaña **Actions**.
2. Abrí la ejecución más reciente (en verde) de **Build Android APK (Standalone)**.
3. Bajá hasta la sección **Artifacts**.
4. Descargá **`app-release`**, descomprimí el `.zip` e instalá el `.apk` en tu celular Android.
