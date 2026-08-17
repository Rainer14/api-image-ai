import express from 'express';
import cors from 'cors';
import multer from 'multer';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024,
  },
});

const allowedOrigins = (process.env.CORS_ORIGIN || '*')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error('Origen no permitido por CORS'));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin'],
  credentials: false,
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({ limit: '20mb' }));

const PORT = Number(process.env.PORT) || 3001;
const HOST = process.env.HOST || '0.0.0.0';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const HF_API_KEY = process.env.HF_API_KEY;

function cleanJsonText(text) {
  if (!text) return null;
  return text
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();
}

function parseJsonFromText(text) {
  const cleaned = cleanJsonText(text);
  if (!cleaned) return null;

  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

function normalizeNumber(value) {
  if (value === null || value === undefined || value === '') return null;

  const cleaned = String(value).trim().replace(/[^0-9,\.]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === ',') return null;

  if (cleaned.includes(',') && cleaned.includes('.')) {
    const lastComma = cleaned.lastIndexOf(',');
    const lastDot = cleaned.lastIndexOf('.');
    const decimalSeparator = lastComma > lastDot ? ',' : '.';
    const thousandsSeparator = decimalSeparator === ',' ? '.' : ',';
    const normalized = cleaned.replace(new RegExp(`\\${thousandsSeparator}`, 'g'), '').replace(decimalSeparator, '.');
    return Number.isFinite(Number(normalized)) ? Number(normalized).toFixed(2) : null;
  }

  if (cleaned.includes(',')) {
    const parts = cleaned.split(',');
    if (parts.length > 2) return null;
    const integerPart = parts[0].replace(/\./g, '');
    const decimalPart = (parts[1] || '00').slice(0, 2);
    const normalized = `${integerPart}.${decimalPart}`;
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed.toFixed(2) : null;
  }

  if (cleaned.includes('.')) {
    const parts = cleaned.split('.');
    if (parts.length === 2 && parts[1].length <= 2) {
      const parsed = Number(cleaned);
      return Number.isFinite(parsed) ? parsed.toFixed(2) : null;
    }

    const normalized = parts.join('');
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed.toFixed(2) : null;
  }

  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed.toFixed(2) : null;
}

function normalizePriceValue(value) {
  if (value === null || value === undefined || value === '') return null;

  const raw = String(value).trim();
  if (!raw) return null;

  const digitsOnly = raw.replace(/[^0-9]/g, '');
  if (!digitsOnly) return normalizeNumber(value);

  const normalized = normalizeNumber(value);
  if (!normalized) return null;

  const asNumber = Number(normalized);
  if (!Number.isFinite(asNumber)) return null;

  const noDecimal = !raw.includes('.') && !raw.includes(',');
  const hasDecimalWithTrailingZero = /[.,]\d{2}$/.test(raw) && raw.replace(/[^0-9]/g, '').length >= 5;

  const integerPartDigits = raw.replace(/[^0-9]/g, '').slice(0, -2).length;
  const shouldDivideBy100 =
    (noDecimal && digitsOnly.length === 5 && asNumber >= 100 && asNumber < 100000) ||
    (hasDecimalWithTrailingZero && integerPartDigits === 5 && asNumber >= 100 && asNumber < 100000);

  if (shouldDivideBy100) {
    return (asNumber / 100).toFixed(2);
  }

  return normalized;
}

function normalizeResult(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};

  const rawText =
    source.rawText ||
    source.extractedText ||
    source.descripcion ||
    source.text ||
    '';

  const nombreProducto =
    source.nombreProducto ||
    source.productName ||
    source.title ||
    source.nombre ||
    null;

  const precio = normalizePriceValue(
    source.precio ?? source.price ?? source.precioTotal ?? source.totalPrice
  );

  const precioMayor = normalizePriceValue(
    source.precioMayor ?? source.precio_mayor ?? source.mayorPrice ?? source.precioMayorValue
  );

  const precioDetal = normalizePriceValue(
    source.precioDetal ?? source.precio_detal ?? source.detailPrice ?? source.precioDetalValue
  );

  const codigo =
    source.codigo ||
    source.barcode ||
    source.code ||
    source.codigoBarras ||
    null;

  const fecha =
    source.fecha ||
    source.date ||
    source.fechaEmision ||
    null;

  const iva = normalizePriceValue(
    source.iva ?? source.IVA ?? source.tax ?? source.ivaValue
  );

  const proveedor = source.proveedor || source.provider || null;
  const confianza = source.confianza ?? source.confidence ?? null;

  return {
    nombreProducto: nombreProducto || null,
    precio,
    precioMayor,
    precioDetal,
    codigo: codigo ? String(codigo) : null,
    fecha,
    iva,
    proveedor,
    confianza,
    rawText,
    descripcion: source.descripcion || rawText || null,
  };
}

async function callGemini(file) {
  if (!GEMINI_API_KEY) {
    return { available: false, reason: 'Falta GEMINI_API_KEY en el .env' };
  }

  const base64 = file.buffer.toString('base64');
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: `Analiza esta imagen y devuelve SOLO JSON válido en español. Usa este esquema exacto: { "nombreProducto": "...", "precio": "...", "precioMayor": "...", "precioDetal": "...", "codigo": "...", "fecha": "...", "iva": "...", "proveedor": "...", "confianza": "...", "descripcion": "...", "rawText": "..." }. Si no encuentras un valor, usa null.`,
              },
              {
                inlineData: {
                  mimeType: file.mimetype || 'image/jpeg',
                  data: base64,
                },
              },
            ],
          },
        ],
      }),
    }
  );

  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload?.error?.message || 'Error al consultar Gemini');
  }

  const text =
    payload?.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || '')
      .join('') || '';

  const parsed = parseJsonFromText(text) || normalizeResult({ rawText: text });

  return {
    available: true,
    provider: 'gemini',
    model,
    ok: true,
    data: normalizeResult(parsed),
    rawText: parsed?.rawText || text,
  };
}

async function callHuggingFace(file) {
  if (!HF_API_KEY) {
    return { available: false, reason: 'Falta HF_API_KEY en el .env' };
  }

  const response = await fetch(
    'https://api-inference.huggingface.co/models/Salesforce/blip-image-captioning-large',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${HF_API_KEY}`,
        'Content-Type': file.mimetype || 'image/jpeg',
      },
      body: file.buffer,
    }
  );

  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload?.error || 'Error al consultar Hugging Face');
  }

  const caption = Array.isArray(payload)
    ? payload[0]?.generated_text || payload[0]?.caption || ''
    : payload?.generated_text || payload?.caption || '';

  return {
    available: true,
    provider: 'huggingface',
    model: 'Salesforce/blip-image-captioning-large',
    ok: true,
    data: normalizeResult({
      descripcion: caption,
      rawText: caption,
    }),
    rawText: caption,
  };
}

async function analyzeImage(file, preferredProvider = 'auto') {
  const providers = [];

  if (preferredProvider === 'gemini') providers.push('gemini');
  if (preferredProvider === 'huggingface') providers.push('huggingface');
  if (preferredProvider === 'auto') {
    if (GEMINI_API_KEY) providers.push('gemini');
    if (HF_API_KEY) providers.push('huggingface');
  }

  if (!providers.length) {
    throw new Error('No hay ninguna IA configurada. Agrega GEMINI_API_KEY o HF_API_KEY en tu .env');
  }

  let lastError = null;

  for (const provider of providers) {
    try {
      if (provider === 'gemini') {
        const result = await callGemini(file);
        if (result.available) return result;
        lastError = new Error(result.reason || 'Gemini no disponible');
      }

      if (provider === 'huggingface') {
        const result = await callHuggingFace(file);
        if (result.available) return result;
        lastError = new Error(result.reason || 'Hugging Face no disponible');
      }
    } catch (error) {
      lastError = error;
      console.error(`Error con proveedor ${provider}:`, error);
    }
  }

  throw lastError || new Error('No se pudo analizar la imagen con ninguna IA disponible');
}

app.get('/', (req, res) => {
  res.json({
    ok: true,
    message: 'API de visión enfocada en Gemini y soporte gratuito opcional.',
    providers: {
      gemini: !!GEMINI_API_KEY,
      huggingface: !!HF_API_KEY,
    },
    endpoints: {
      health: 'GET /health',
      providers: 'GET /providers',
      extract: 'POST /extract',
    },
  });
});

app.get('/health', (req, res) => {
  res.json({ ok: true, status: 'healthy' });
});

app.get('/providers', (req, res) => {
  res.json({
    ok: true,
    gemini: !!GEMINI_API_KEY,
    huggingface: !!HF_API_KEY,
    available: [
      ...(GEMINI_API_KEY ? ['gemini'] : []),
      ...(HF_API_KEY ? ['huggingface'] : []),
    ],
  });
});

async function handleImageRequest(req, res, fieldName) {
  try {
    if (!req.file) {
      return res.status(400).json({
        ok: false,
        error: `Debes enviar la imagen en el campo "${fieldName}".`,
      });
    }

    const provider = (req.query.provider || 'auto').toString();
    const result = await analyzeImage(req.file, provider);

    return res.json({
      ok: true,
      provider: result.provider,
      model: result.model || null,
      file: {
        originalname: req.file.originalname,
        mimetype: req.file.mimetype,
        size: req.file.size,
      },
      data: result.data,
      extractedText: result.rawText || '',
      raw: result.rawText || '',
    });
  } catch (error) {
    console.error('Error al procesar la imagen:', error);
    return res.status(500).json({
      ok: false,
      error: 'No se pudo procesar la imagen con la IA disponible.',
      details: error.message,
    });
  }
}

app.post('/extract', upload.single('image'), async (req, res) => {
  return handleImageRequest(req, res, 'image');
});

app.post('/ocr', upload.single('file'), async (req, res) => {
  return handleImageRequest(req, res, 'file');
});

app.listen(PORT, HOST, () => {
  console.log(`API de visión activa en http://${HOST}:${PORT}`);
  console.log(`Gemini disponible: ${!!GEMINI_API_KEY}`);
  console.log(`Hugging Face disponible: ${!!HF_API_KEY}`);
  console.log(`CORS origen permitido: ${allowedOrigins.join(', ') || '*'}`);
});
