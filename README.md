# EpubPrep

Aplicación de escritorio para **Windows** diseñada para limpiar, normalizar metadatos y portadas en español desde repositorios gratuitos, incrustar etiquetas duales (**EPUB 2** + **EPUB 3**) de forma segura y enviar los libros verificados a la carpeta `ingest` de **Calibre-Web Automated** (listos para sincronizar con **Kobo Clara Colour**).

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

# 7. Generar instalador Windows (.exe NSIS en español) y ejecutable portátil (.exe)
npm run dist:win
```

Los ejecutables finales de Windows x64 se generan en la carpeta `release/`:

- `release/EpubPrep-Setup-0.1.0-x64.exe` — Instalador clásico de Windows en español (NSIS, con elección de carpeta y accesos directos).
- `release/EpubPrep-Portable-0.1.0-x64.exe` — Ejecutable portátil listo para abrir sin instalación.

---

## Guía rápida: configurar la carpeta `ingest` del NAS

1. Abre **EpubPrep** y haz clic en **Ajustes** en la barra superior.
2. En **Ruta `ingest` del NAS (Calibre-Web Automated)**, verifica o escribe la ruta UNC compartida de red en Windows:
   ```text
   \\192.168.31.13\docker\calibre-web-automated\ingest
   ```
   *(También puedes usar una unidad de red mapeada como `Z:\ingest` o pulsar **Examinar**).*
3. Haz clic en **Probar acceso a carpeta**. EpubPrep comprobará en tiempo real que la carpeta existe y tiene permisos de lectura y escritura.
   - Si Windows solicita credenciales SMB del NAS, abre primero la ruta una vez en el Explorador de archivos de Windows y marca *Recordar mis credenciales*.
4. Revisa la **Carpeta local de respaldos**: antes de modificar cualquier `.epub`, EpubPrep crea obligatoriamente una copia exacta sin sobrescribir respaldos anteriores.
5. Elige el **Modo de envío**:
   - **Copiar al NAS (recomendado)**: deja tus archivos originales intactos en la carpeta de trabajo tras copiar y verificar el tamaño en `ingest`.
   - **Mover al NAS**: elimina el archivo de origen únicamente después de confirmar el respaldo local, la integridad del nuevo EPUB (`mimetype` sin compresión + lectura de validación) y la coincidencia exacta de tamaño en el NAS.
6. Pulsa **Guardar cambios** (se almacenan automáticamente en la base local SQLite dentro de `%APPDATA%\epub-prep`).

---

## Flujo de trabajo recomendado

1. Arrastra archivos `.epub` o carpetas completas a EpubPrep.
2. Pulsa **Buscar y normalizar** para consultar en paralelo **Apple Books**, **Google Books** y **Open Library** con reglas estrictas anti-inglés y tu diccionario canónico local.
3. Revisa propuestas, aplica ediciones en bloque de **Autor / Serie / Numeración secuencial (`1, 2, 3…`)** y compara portadas HD en **Portadas**.
4. Marca los libros como **Aprobados** y pulsa **Exportar al NAS**.
