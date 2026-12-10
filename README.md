# Valkysaurios

Web para guardar fichas privadas de criaturas de ARK: Survival Ascended.

## Datos y privacidad

La versión de GitHub Pages guarda las fichas y sus imágenes en IndexedDB del navegador que se esté usando. No hay cuentas ni una base de datos compartida en esta versión: otra persona o un navegador distinto no verá esas fichas. Borrar los datos del sitio en el navegador puede eliminarlas; usa **Exportar mis dinos** para conservar un respaldo ZIP y **Importar archivo ZIP** para moverlas.

Las fichas no se envían a GitHub. La lectura OCR carga los componentes públicos de Tesseract.js desde jsDelivr y los datos de idioma desde tessdata.projectnaptha.com; la captura de binoculares se procesa localmente en el navegador.

## Publicación

GitHub Actions publica el contenido de `github-site/` como GitHub Pages.
