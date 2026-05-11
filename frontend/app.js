// ──────────────────────────────────────────────────────────────────────────────
// app.js — Frontend de la Galería S3
// Laboratorio 9: Cloud Storage (S3)
// GitHub: ArgenisSalazar
//
// SEGURIDAD: Este archivo NO contiene credenciales de AWS.
// El navegador se comunica con el backend para obtener presigned URLs.
// El archivo viaja DIRECTAMENTE del navegador a S3, sin pasar por el backend.
// ──────────────────────────────────────────────────────────────────────────────

const API         = 'http://localhost:3000';
const MAX_SIZE_MB = 5;
const MAX_SIZE_B  = MAX_SIZE_MB * 1024 * 1024;
const ALLOWED     = ['image/jpeg', 'image/png', 'image/webp'];

// ── Referencias DOM ───────────────────────────────────────────────────────────
const dropZone    = document.getElementById('dropZone');
const fileInput   = document.getElementById('fileInput');
const fileInfo    = document.getElementById('fileInfo');
const fileName    = document.getElementById('fileName');
const fileSize    = document.getElementById('fileSize');
const uploadBtn   = document.getElementById('uploadBtn');
const statusBar   = document.getElementById('statusBar');
const statusMsg   = document.getElementById('statusMsg');
const progressFill= document.getElementById('progressFill');
const gallery     = document.getElementById('gallery');
const refreshBtn  = document.getElementById('refreshBtn');

let selectedFile = null;

// ── Utilidades ────────────────────────────────────────────────────────────────
const formatSize = (bytes) => {
  if (bytes < 1024)       return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
};

const setStatus = (msg, type = 'info') => {
  statusBar.className = `status-bar ${type}`;
  statusBar.classList.remove('hidden');
  statusMsg.textContent = msg;
};

const setProgress = (pct) => {
  progressFill.style.width = `${pct}%`;
};

// ── Validación del archivo ────────────────────────────────────────────────────
const validateFile = (file) => {
  if (!file) return 'Selecciona un archivo.';
  if (!ALLOWED.includes(file.type))
    return `Tipo no permitido: ${file.type}. Solo JPG, PNG o WebP.`;
  if (file.size > MAX_SIZE_B)
    return `El archivo pesa ${formatSize(file.size)}. Máximo ${MAX_SIZE_MB} MB.`;
  return null; // sin error
};

const previewFile = (file) => {
  const err = validateFile(file);
  if (err) {
    setStatus(err, 'error');
    uploadBtn.disabled = true;
    selectedFile = null;
    return;
  }
  selectedFile = file;
  fileName.textContent = file.name;
  fileSize.textContent = `(${formatSize(file.size)})`;
  fileInfo.classList.remove('hidden');
  uploadBtn.disabled = false;
  statusBar.classList.add('hidden');
};

// ── Eventos de selección de archivo ──────────────────────────────────────────
fileInput.addEventListener('change', (e) => {
  if (e.target.files[0]) previewFile(e.target.files[0]);
});

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('drag-over');
});
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file) previewFile(file);
});

// ── Carga del archivo a S3 (flujo de presigned URL) ──────────────────────────
uploadBtn.addEventListener('click', async () => {
  if (!selectedFile) return;

  uploadBtn.disabled = true;
  setStatus('Solicitando URL al backend...', 'info');
  setProgress(10);

  try {
    // PASO 1: Pedir presigned URL al backend
    const urlRes = await fetch(`${API}/api/upload-url`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        filename:    selectedFile.name,
        contentType: selectedFile.type,
        sizeBytes:   selectedFile.size,
      }),
    });

    if (!urlRes.ok) {
      const { error } = await urlRes.json();
      throw new Error(error || 'Error al obtener la URL de carga');
    }

    const { uploadUrl } = await urlRes.json();

    setStatus('Subiendo imagen directamente a S3...', 'info');
    setProgress(40);

    // PASO 2: PUT directo al endpoint de S3 (el archivo NO pasa por el backend)
    const s3Res = await fetch(uploadUrl, {
      method:  'PUT',
      headers: { 'Content-Type': selectedFile.type },
      body:    selectedFile,
    });

    if (!s3Res.ok) {
      throw new Error(`S3 rechazó el archivo (HTTP ${s3Res.status})`);
    }

    setProgress(100);
    setStatus('Imagen subida correctamente a S3.', 'success');

    // Limpiar selección
    selectedFile = null;
    fileInfo.classList.add('hidden');
    fileInput.value = '';
    uploadBtn.disabled = true;

    // Refrescar la galería
    setTimeout(loadGallery, 500);

  } catch (err) {
    setStatus(`Error: ${err.message}`, 'error');
    setProgress(0);
    uploadBtn.disabled = false;
  }
});

// ── Cargar galería desde el backend ──────────────────────────────────────────
async function loadGallery() {
  gallery.innerHTML = '<p class="loading-msg">Cargando imágenes...</p>';

  try {
    const res   = await fetch(`${API}/api/images`);
    const items = await res.json();

    if (!items.length) {
      gallery.innerHTML = '<p class="loading-msg">No hay imágenes en el bucket.</p>';
      return;
    }

    gallery.innerHTML = items.map((img) => `
      <div class="card" data-key="${escapeHtml(img.key)}">
        <div class="card-img-wrap">
          <img
            src="${img.url}"
            alt="${escapeHtml(img.name)}"
            loading="lazy"
            onerror="this.src='data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%221em%22 font-size=%2280%22>🖼</text></svg>'"
          />
        </div>
        <div class="card-info">
          <p class="card-name" title="${escapeHtml(img.name)}">${escapeHtml(img.name)}</p>
          <p class="card-meta">${img.sizeMB} MB</p>
        </div>
        <button class="btn-delete" onclick="deleteImage('${escapeHtml(img.key)}', this)">
          Eliminar
        </button>
      </div>
    `).join('');

  } catch (err) {
    gallery.innerHTML = `<p class="loading-msg error">Error al cargar imágenes: ${err.message}</p>`;
  }
}

// ── Eliminar imagen ───────────────────────────────────────────────────────────
async function deleteImage(key, btn) {
  if (!confirm(`¿Eliminar "${key.replace('originales/', '')}"?`)) return;

  btn.disabled    = true;
  btn.textContent = 'Eliminando...';

  try {
    const res = await fetch(`${API}/api/images/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error('Error al eliminar');
    // Quitar la tarjeta del DOM sin recargar toda la galería
    btn.closest('.card').remove();
    if (!gallery.querySelector('.card')) {
      gallery.innerHTML = '<p class="loading-msg">No hay imágenes en el bucket.</p>';
    }
  } catch (err) {
    alert(`Error: ${err.message}`);
    btn.disabled    = false;
    btn.textContent = 'Eliminar';
  }
}

// ── Helpers de seguridad ──────────────────────────────────────────────────────
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Botón Actualizar ──────────────────────────────────────────────────────────
refreshBtn.addEventListener('click', loadGallery);

// ── Carga inicial ─────────────────────────────────────────────────────────────
loadGallery();
