# Lector de imágenes API

API Node.js para extraer datos de imágenes usando Google Gemini (si se dispone de clave) y Tesseract como fallback local.

Endpoints:

- `POST /extract` — multipart/form-data, campo `image` con la imagen a procesar.

Instalación:

```bash
npm install
```

Variables de entorno (opcional para usar Gemini):

- `GEMINI_API_KEY` — clave de Gemini/Google
- `GEMINI_MODEL` — modelo a usar (ej: `gemini-3.5-flash`)

Ejecutar:

```bash
npm start
```

Ejemplo de uso con `curl`:

```bash
curl -X POST -F "image=@/ruta/a/tu/imagen.jpg" http://localhost:3000/extract
```

Respuesta:

La API devuelve JSON con la fuente (`gemini` o `tesseract`) y el objeto `parsed` con campos extraídos.
