// ──────────────────────────────────────────────────────────────────────────────
// server.js — Backend de la Galería S3
// Laboratorio 9: Cloud Storage (S3)
// GitHub: ArgenisSalazar
// ──────────────────────────────────────────────────────────────────────────────
require('dotenv').config();

const express    = require('express');
const cors       = require('cors');
const crypto     = require('crypto');
const path       = require('path');

const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

// ── Configuración ─────────────────────────────────────────────────────────────
const app    = express();
const PORT   = process.env.PORT || 3000;
const BUCKET = process.env.S3_BUCKET;
const REGION = process.env.AWS_REGION || 'us-east-1';

// Tipos MIME permitidos y tamaño máximo
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_SIZE_MB   = 5;
const MAX_SIZE_B    = MAX_SIZE_MB * 1024 * 1024;

// Cliente S3 — Las credenciales se leen automáticamente de las variables de entorno
const s3 = new S3Client({
  region: REGION,
  requestChecksumCalculation: 'WHEN_REQUIRED',  // Evita checksum automático en presigned URLs
});

// ── Middlewares ───────────────────────────────────────────────────────────────
app.use(cors({
  origin: ['http://localhost:8080', 'http://localhost:3000', 'http://127.0.0.1:5500'],
  methods: ['GET', 'POST', 'DELETE'],
}));
app.use(express.json());

// Servir el frontend desde /frontend (opcional para desarrollo local)
app.use(express.static(path.join(__dirname, '../frontend')));

// ── Verificación de configuración al arrancar ─────────────────────────────────
if (!BUCKET) {
  console.error('[ERROR] La variable S3_BUCKET no está configurada en .env');
  process.exit(1);
}

// ──────────────────────────────────────────────────────────────────────────────
// ENDPOINT 1: POST /api/upload-url
// Genera una presigned URL para subir una imagen directamente a S3 desde
// el navegador. El archivo NUNCA pasa por este servidor (ahorra ancho de banda
// y mantiene las credenciales ocultas al cliente).
// ──────────────────────────────────────────────────────────────────────────────
app.post('/api/upload-url', async (req, res) => {
  try {
    const { filename, contentType, sizeBytes } = req.body;

    // Validación en el backend (no confiar solo en el frontend)
    if (!filename || !contentType || !sizeBytes) {
      return res.status(400).json({ error: 'Faltan campos: filename, contentType, sizeBytes' });
    }
    if (!ALLOWED_TYPES.includes(contentType)) {
      return res.status(400).json({ error: `Tipo no permitido: ${contentType}. Solo jpeg, png, webp.` });
    }
    if (sizeBytes > MAX_SIZE_B) {
      return res.status(400).json({ error: `Archivo demasiado grande (${(sizeBytes / 1024 / 1024).toFixed(2)} MB). Máximo ${MAX_SIZE_MB} MB.` });
    }

    // Nombre seguro y único para evitar colisiones y sanitizar el nombre original
    const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const uniqueKey    = `originales/${Date.now()}-${crypto.randomBytes(6).toString('hex')}-${safeFilename}`;

    const command = new PutObjectCommand({
      Bucket:      BUCKET,
      Key:         uniqueKey,
      ContentType: contentType,
      // ServerSideEncryption se omite aquí porque el bucket ya tiene SSE-S3
      // por defecto y agregarlo en el comando firma headers extra que el
      // navegador no puede enviar, causando 403 en el PUT directo a S3.
    });

    // URL válida por 5 minutos (300 segundos)
    const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 300 });

    console.log(`[UPLOAD-URL] Generada para: ${uniqueKey}`);
    res.json({ uploadUrl, key: uniqueKey });

  } catch (err) {
    console.error('[UPLOAD-URL] Error:', err.message);
    res.status(500).json({ error: 'Error interno al generar la URL de carga' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// ENDPOINT 2: GET /api/images
// Lista todos los objetos del bucket en el prefijo originales/ y devuelve
// presigned URLs de visualización válidas por 15 minutos (900 segundos).
// ──────────────────────────────────────────────────────────────────────────────
app.get('/api/images', async (req, res) => {
  try {
    const listCommand = new ListObjectsV2Command({
      Bucket: BUCKET,
      Prefix: 'originales/',
    });

    const listResult = await s3.send(listCommand);
    const objects    = listResult.Contents || [];

    // Excluir la "carpeta" vacía (objeto con key terminado en /)
    const images = objects.filter(obj => !obj.Key.endsWith('/'));

    // Generar presigned URL de GET para cada objeto
    const items = await Promise.all(images.map(async (obj) => {
      const viewCommand = new GetObjectCommand({
        Bucket: BUCKET,
        Key:    obj.Key,
      });
      const viewUrl = await getSignedUrl(s3, viewCommand, { expiresIn: 900 });

      return {
        key:          obj.Key,
        name:         obj.Key.replace('originales/', ''),
        sizeBytes:    obj.Size,
        sizeMB:       (obj.Size / 1024 / 1024).toFixed(2),
        lastModified: obj.LastModified,
        url:          viewUrl,
      };
    }));

    // Más recientes primero
    items.sort((a, b) => new Date(b.lastModified) - new Date(a.lastModified));

    console.log(`[LIST] ${items.length} imágenes listadas`);
    res.json(items);

  } catch (err) {
    console.error('[LIST] Error:', err.message);
    res.status(500).json({ error: 'Error al listar imágenes del bucket' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// ENDPOINT 3: DELETE /api/images/:key(*)
// Elimina un objeto del bucket dado su key completa.
// ──────────────────────────────────────────────────────────────────────────────
app.delete('/api/images/:key(*)', async (req, res) => {
  try {
    const key = req.params.key;

    // Seguridad: evitar path traversal
    if (!key.startsWith('originales/') || key.includes('..')) {
      return res.status(400).json({ error: 'Key inválida' });
    }

    const command = new DeleteObjectCommand({
      Bucket: BUCKET,
      Key:    key,
    });
    await s3.send(command);

    console.log(`[DELETE] Eliminado: ${key}`);
    res.json({ deleted: true, key });

  } catch (err) {
    console.error('[DELETE] Error:', err.message);
    res.status(500).json({ error: 'Error al eliminar la imagen' });
  }
});

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({ status: 'ok', bucket: BUCKET, region: REGION });
});

// ── Arrancar servidor ─────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n  Galería S3 — Backend\n`);
  console.log(`  Bucket  : ${BUCKET}`);
  console.log(`  Región  : ${REGION}`);
  console.log(`  Puerto  : http://localhost:${PORT}`);
  console.log(`  Frontend: http://localhost:${PORT}/index.html\n`);
});
