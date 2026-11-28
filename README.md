# EpubPrep

Aplicación de escritorio para **Windows** diseñada para limpiar, normalizar metadatos y portadas en español desde repositorios gratuitos, incrustar etiquetas duales (**EPUB 2** + **EPUB 3**) de forma segura, enviar los libros verificados a la carpeta `ingest` de **Calibre-Web Automated** (listos para **Kobo Clara Colour**) y actualizarse automáticamente desde **GitHub Releases**.

---

## Requisitos

- **Node.js 20+** y **npm 10+**
- **Windows 10/11 (x64)** para ejecutar los artefactos `.exe`

---

## Comandos principales

```bash
# 1. Instalar dependencias
npm install

# 2. Servidor de desarrollo web (puerto 3000)
npm run dev

# 3. Compilar e iniciar la app de escritorio Electron en local
npm run start:electron

# 4. Comprobación estricta de tipos TypeScript
npm run typecheck

# 5. Ejecutar toda la suite de pruebas automatizadas
npm run test

# 6. Compilar frontend (Vite) + proceso principal/preload (Electron)
npm run build

# 7. Compilar instalador NSIS (.exe en español) + Portátil (.exe) localmente en Windows
npm run dist:win
```

---

## Compilación automática en GitHub y actualizaciones automáticas

El proyecto está conectado al repositorio **`https://github.com/matkdark-cmyk/EpubPrep`** mediante `.github/workflows/release-windows.yml` y `electron-updater`.

### 1. Cómo subir el proyecto y activar la compilación nativa en Windows

```bash
git init
git add .
git commit -m "EpubPrep inicial con empaquetado Windows y auto-actualización"
git branch -M main
git remote add origin https://github.com/matkdark-cmyk/EpubPrep.git
git push -u origin main
```

### 2. Qué ocurre automáticamente en cada `git push` a `main`

1. **GitHub Actions** inicia un runner nativo **`windows-latest`**.
2. Genera los íconos, ejecuta `npm run typecheck` y toda la suite `npm run test`.
3. Incrementa automáticamente la versión de publicación (`0.1.<run_number>`, o usa el tag exacto si subes `vX.Y.Z`).
4. Empaqueta de forma nativa en Windows x64 y sube a **GitHub Releases**:
   - `EpubPrep-Setup-<versión>-x64.exe` — Instalador nativo de Windows en español (NSIS, compatible con actualizaciones automáticas silenciosas).
   - `EpubPrep-Setup-<versión>-x64.exe.blockmap` — Mapa diferencial para descargas rápidas.
   - `EpubPrep-Portable-<versión>-x64.exe` — Ejecutable portátil sin instalación.
   - `latest.yml` — Manifiesto que consulta automáticamente la app instalada.

> **Permiso recomendado en GitHub:** en *Settings → Actions → General → Workflow permissions*, verifica que esté activo **Read and write permissions** (el workflow ya declara `permissions: contents: write`).

### 3. Cómo funciona la actualización automática dentro de EpubPrep

- Al abrir la app (y periódicamente cada 30 minutos, o al pulsar el botón de actualizar en la barra superior), **EpubPrep** consulta `matkdark-cmyk/EpubPrep` en GitHub Releases.
- Si detecta una versión nueva, muestra una **ventana emergente** informando la versión disponible.
- Al aceptar (**Descargar e instalar ahora**):
  1. Guarda automáticamente tu sesión actual (libros cargados, ediciones pendientes, portadas elegidas, selección, filtro y configuración SQLite).
  2. Muestra una **ventanita de avance en tiempo real** con porcentaje, MB descargados y velocidad.
  3. Instala la actualización automáticamente en segundo plano y **reinicia EpubPrep sola**.
  4. Al volver a abrirse, muestra una **ventanita confirmando la nueva versión** y **restaura todo exactamente donde lo dejaste** sin perder ningún dato.

---

## Guía rápida: configurar la carpeta `ingest` del NAS

1. Abre **EpubPrep** y haz clic en **Ajustes** en la barra superior.
2. En **Ruta `ingest` del NAS (Calibre-Web Automated)**, verifica o escribe la ruta UNC compartida en Windows:
   ```text
   \\192.168.31.13\docker\calibre-web-automated\ingest
   ```
3. Haz clic en **Probar acceso a carpeta** para validar lectura y escritura en tiempo real.
4. Revisa la **Carpeta local de respaldos** (siempre crea copia sin sobrescribir antes de modificar un EPUB).
5. Elige **Copiar al NAS** (recomendado) o **Mover al NAS** y pulsa **Guardar cambios**.
