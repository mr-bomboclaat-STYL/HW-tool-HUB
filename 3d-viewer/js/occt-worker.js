const CDN = 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist';
let occt = null;

async function initOCCT() {
  if (occt) return;
  importScripts(`${CDN}/occt-import-js.js`);
  occt = await self.occtimportjs({ locateFile: (f) => `${CDN}/${f}` });
}

self.onmessage = async (e) => {
  const { id, action, data } = e.data;
  try {
    if (action === 'init') {
      await initOCCT();
      self.postMessage({ id, ok: true });
      return;
    }
    if (action === 'parse') {
      await initOCCT();
      self.postMessage({ id, status: 'parsing' });
      const fileData = new Uint8Array(data);
      const result = occt.ReadStepFile(fileData, null);
      if (!result.success) throw new Error('Failed to parse STEP file');
      if (!result.meshes || result.meshes.length === 0) throw new Error('STEP file contains no geometry');

      // Extract serializable mesh data (transferable arrays)
      const meshes = [];
      const transfers = [];
      for (let i = 0; i < result.meshes.length; i++) {
        const m = result.meshes[i];
        const pos = new Float32Array(m.attributes.position.array);
        const entry = { position: pos, color: m.color || null };
        transfers.push(pos.buffer);
        if (m.attributes.normal) {
          entry.normal = new Float32Array(m.attributes.normal.array);
          transfers.push(entry.normal.buffer);
        }
        if (m.index) {
          entry.index = new Uint32Array(m.index.array);
          transfers.push(entry.index.buffer);
        }
        meshes.push(entry);
      }
      self.postMessage({ id, ok: true, meshes }, transfers);
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err.message });
  }
};
