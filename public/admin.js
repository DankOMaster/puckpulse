/**
 * PuckPulse Admin Publish Console
 * Authenticates via X-Admin-Password header (never stored in URLs).
 */

const passInput = document.getElementById('admin-password');
const statusBox = document.getElementById('admin-status');
const publishBtn = document.getElementById('btn-publish');
const loadBtn = document.getElementById('btn-load-current');
const clearBtn = document.getElementById('btn-clear-published');

const textareas = {
  1: document.getElementById('admin-list-1'),
  2: document.getElementById('admin-list-2'),
  3: document.getElementById('admin-list-3'),
};

function showStatus(message, type = 'info') {
  statusBox.textContent = message;
  statusBox.className = `status-box ${type === 'ok' ? 'ok' : type === 'err' ? 'err' : ''}`;
  statusBox.classList.remove('hidden');
}

function getPassword() {
  const pw = passInput.value.trim();
  if (!pw) {
    showStatus('Enter your Admin Password first.', 'err');
    passInput.focus();
    return null;
  }
  return pw;
}

/**
 * Resize/compress phone screenshots client-side (max 1280px width, JPEG 0.85)
 * so Retina iPhone/Android screenshots upload fast and never hit size caps.
 */
async function compressImageToDataUrl(file) {
  const rawUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read selected image.'));
    reader.readAsDataURL(file);
  });

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxWidth = 1280;
      const scale = img.width > maxWidth ? maxWidth / img.width : 1;
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(rawUrl);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
}

async function handleScreenshotUpload(listNum, file) {
  const pw = getPassword();
  if (!pw || !file) return;

  showStatus(`Reading Pick #${listNum} screenshot with Cloudflare Workers AI...`);
  try {
    const image = await compressImageToDataUrl(file);
    if (image.length > 3.8 * 1024 * 1024) {
      showStatus('Screenshot is still too large after compression. Try cropping to the player list.', 'err');
      return;
    }
    const res = await fetch('/api/admin/parse-screenshot', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Password': pw,
      },
      body: JSON.stringify({ image }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Failed (${res.status})`);

    const names = Array.isArray(data.players) ? data.players : [];
    if (names.length === 0) {
      showStatus(`No player names detected in Pick #${listNum} screenshot. Paste names manually.`, 'err');
      return;
    }
    textareas[listNum].value = names.join('\n');
    showStatus(`Extracted ${names.length} players into Pick #${listNum}. Review and tap Publish.`, 'ok');
  } catch (err) {
    showStatus(err?.message || 'Screenshot scan failed.', 'err');
  }
}

document.querySelectorAll('[data-upload-list]').forEach((input) => {
  input.addEventListener('change', async (e) => {
    const listNum = Number(input.getAttribute('data-upload-list'));
    const file = e.target.files?.[0];
    if (file) await handleScreenshotUpload(listNum, file);
    input.value = '';
  });
});

loadBtn.addEventListener('click', async () => {
  const pw = getPassword();
  if (!pw) return;
  showStatus('Loading currently published lists...');
  try {
    const res = await fetch('/api/admin/status', {
      headers: { 'X-Admin-Password': pw, Accept: 'application/json' },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Error (${res.status})`);

    if (!data.published) {
      showStatus(`No lists published yet for ${data.date} (site is currently on auto NHL scoring tiers).`);
      return;
    }
    textareas[1].value = Array.isArray(data.published.list1)
      ? data.published.list1.join('\n')
      : data.published.list1 || '';
    textareas[2].value = Array.isArray(data.published.list2)
      ? data.published.list2.join('\n')
      : data.published.list2 || '';
    textareas[3].value = Array.isArray(data.published.list3)
      ? data.published.list3.join('\n')
      : data.published.list3 || '';
    showStatus(`Loaded published lists for ${data.date} (published at ${data.published.publishedAt}).`, 'ok');
  } catch (err) {
    showStatus(err?.message || 'Failed to load current status.', 'err');
  }
});

clearBtn.addEventListener('click', async () => {
  const pw = getPassword();
  if (!pw) return;
  showStatus('Clearing published lists...');
  try {
    const res = await fetch('/api/admin/publish', {
      method: 'DELETE',
      headers: { 'X-Admin-Password': pw, Accept: 'application/json' },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Error (${res.status})`);
    textareas[1].value = '';
    textareas[2].value = '';
    textareas[3].value = '';
    showStatus(`Cleared published lists for ${data.date}. Site reverted to automatic NHL tiers.`, 'ok');
  } catch (err) {
    showStatus(err?.message || 'Failed to clear published lists.', 'err');
  }
});

document.getElementById('publish-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = getPassword();
  if (!pw) return;

  publishBtn.disabled = true;
  publishBtn.textContent = 'Publishing Live...';
  showStatus('Matching tonight’s NHL rosters, fetching live game logs & ESPN injuries, and updating all users...');

  try {
    const res = await fetch('/api/admin/publish', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Password': pw,
      },
      body: JSON.stringify({
        list1: textareas[1].value,
        list2: textareas[2].value,
        list3: textareas[3].value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Publish failed (${res.status})`);

    const unmatchedNote =
      data.unmatched && data.unmatched.length > 0
        ? ` Unmatched names (check spelling): ${data.unmatched.map((u) => `Pick #${u.list} "${u.name}"`).join(', ')}.`
        : ' All players matched official NHL rosters!';

    showStatus(
      `Published for ${data.date}! Pick #1 (${data.counts[1]}): ${data.recommended[1] || '—'} · Pick #2 (${data.counts[2]}): ${data.recommended[2] || '—'} · Pick #3 (${data.counts[3]}): ${data.recommended[3] || '—'}.${unmatchedNote}`,
      'ok'
    );
  } catch (err) {
    showStatus(err?.message || 'Failed to publish lists.', 'err');
  } finally {
    publishBtn.disabled = false;
    publishBtn.textContent = 'Publish Live for All Users';
  }
});
