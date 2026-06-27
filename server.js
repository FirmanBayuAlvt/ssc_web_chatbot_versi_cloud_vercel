if (process.env.NODE_ENV !== 'production') {
  require('dotenv').config();
}

const express = require('express');
const cors = require('cors');
const path = require('path');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');
const { Groq } = require('groq-sdk');
const PDFParser = require('pdf2json');

const app = express();
const PORT = process.env.PORT || 3000;

// ============ MIDDLEWARE ============
app.use(cors());
app.use(express.json());

// ============ STATIC FILES ============
const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir));

// Route root untuk mengirim index.html
app.get('/', (req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

// ============ SUPABASE ============
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;
if (!supabaseUrl || !supabaseKey) {
  console.error('❌ SUPABASE_URL atau SUPABASE_ANON_KEY tidak ditemukan');
  throw new Error('Missing Supabase credentials');
}
const supabase = createClient(supabaseUrl, supabaseKey);

// ============ GROQ ============
const GROQ_API_KEY = process.env.GROQ_API_KEY;
if (!GROQ_API_KEY) {
  console.error('❌ GROQ_API_KEY tidak ditemukan');
  throw new Error('Missing GROQ_API_KEY');
}
const groq = new Groq({ apiKey: GROQ_API_KEY });

// ============ MULTER ============
const upload = multer({ storage: multer.memoryStorage() });

// ============ HELPER ============
function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8);
}

// ============ EKSTRAKSI PDF ============
async function extractTextFromPDF(pdfBuffer) {
  return new Promise((resolve, reject) => {
    const pdfParser = new PDFParser();
    let fullText = '';
    pdfParser.on('pdfParser_dataError', reject);
    pdfParser.on('pdfParser_dataReady', (pdfData) => {
      try {
        if (pdfData && pdfData.Pages) {
          for (const page of pdfData.Pages) {
            if (page.Texts) {
              for (const t of page.Texts) {
                if (t.R) {
                  for (const r of t.R) {
                    if (r.T) {
                      let decoded = r.T;
                      try { decoded = decodeURIComponent(r.T); } catch(e) {}
                      fullText += decoded + ' ';
                    }
                  }
                }
              }
            }
            fullText += '\n\n';
          }
        }
        console.log(`📄 Halaman: ${pdfData.Pages?.length || 0}, teks: ${fullText.length} karakter`);
        resolve(fullText.trim());
      } catch (err) { reject(err); }
    });
    pdfParser.parseBuffer(pdfBuffer);
  });
}

// ============ CRUD DOKUMEN ============
app.get('/api/documents', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('documents')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Gagal membaca data' });
  }
});

app.post('/api/documents', async (req, res) => {
  try {
    const { source, text } = req.body;
    if (!source || !text) {
      return res.status(400).json({ error: 'Source dan text wajib diisi' });
    }
    const newDoc = {
      id: generateId(),
      source: source.trim(),
      text: text.trim(),
      type: 'manual',
      created_at: new Date().toISOString()
    };
    const { data, error } = await supabase
      .from('documents')
      .insert([newDoc])
      .select();
    if (error) throw error;
    console.log(`📝 Dokumen manual ditambahkan: "${source}"`);
    res.status(201).json(data[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Gagal menyimpan' });
  }
});

app.put('/api/documents/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { source, text } = req.body;
    const { data, error } = await supabase
      .from('documents')
      .update({ source: source.trim(), text: text.trim(), updated_at: new Date().toISOString() })
      .eq('id', id)
      .select();
    if (error) throw error;
    if (data.length === 0) {
      return res.status(404).json({ error: 'Dokumen tidak ditemukan' });
    }
    console.log(`✏️ Dokumen manual diperbarui: "${source}"`);
    res.json(data[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Gagal update' });
  }
});

app.delete('/api/documents/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { error } = await supabase
      .from('documents')
      .delete()
      .eq('id', id);
    if (error) throw error;
    console.log(`🗑️ Dokumen manual dihapus: ${id}`);
    res.json({ message: 'Dokumen dihapus' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Gagal hapus' });
  }
});

// ============ UPLOAD PDF ============
app.post('/api/upload-pdf', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Tidak ada file' });
    if (req.file.mimetype !== 'application/pdf') {
      return res.status(400).json({ error: 'Hanya file PDF' });
    }
    const text = await extractTextFromPDF(req.file.buffer);
    if (!text) return res.status(400).json({ error: 'PDF tidak mengandung teks' });
    const newDoc = {
      id: generateId(),
      source: `PDF: ${req.file.originalname}`,
      text: text,
      type: 'pdf',
      original_name: req.file.originalname,
      created_at: new Date().toISOString()
    };
    const { data, error } = await supabase
      .from('documents')
      .insert([newDoc])
      .select();
    if (error) throw error;
    console.log(`📄 PDF diproses: "${req.file.originalname}" (${text.length} karakter)`);
    res.json({ message: 'PDF berhasil diproses', doc: data[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Gagal proses PDF: ' + err.message });
  }
});

// ============ CHATBOT ============
app.post('/api/chat', async (req, res) => {
  try {
    const { message } = req.body;
    if (!message) return res.status(400).json({ reply: 'Pesan kosong' });
    console.log(`\n📩 [USER]: ${message}`);

    const { data: docs, error } = await supabase
      .from('documents')
      .select('*');
    if (error) throw error;
    if (docs.length === 0) {
      return res.json({ reply: "Belum ada data. Upload PDF atau tambah manual." });
    }

    const manualDocs = docs.filter(d => d.type === 'manual');
    const pdfDocs = docs.filter(d => d.type === 'pdf');
    let allText = '';
    for (const doc of manualDocs) allText += `[${doc.source}]\n${doc.text}\n\n`;
    for (const doc of pdfDocs) allText += `[${doc.source}]\n${doc.text}\n\n`;

    const MAX_LEN = 6000;
    if (allText.length > MAX_LEN) allText = allText.substring(0, MAX_LEN);
    console.log(`📚 Teks ke AI: ${allText.length} karakter`);

    const systemPrompt = `Anda asisten SSC Telkom University Surabaya. Jawab berdasarkan teks. Jika tidak ada informasi, katakan "Maaf, informasi tidak tersedia." Maksimal 3 kalimat.\n\nTEKS:\n${allText}`;

    const completion = await groq.chat.completions.create({
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: message }],
      model: 'llama-3.1-8b-instant',
      temperature: 0.2,
      max_tokens: 350,
    });
    const reply = completion.choices[0].message.content;
    console.log(`✅ [AI]: ${reply}`);
    res.json({ reply });
  } catch (err) {
    console.error(err);
    res.status(500).json({ reply: 'Maaf, server error: ' + err.message });
  }
});

// ============ FALLBACK ============
// Untuk semua route yang tidak terdefinisi, kirim index.html (SPA support)
app.get('*', (req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

// ============ EXPORT ============
module.exports = app;

// ============ LOCAL SERVER ============
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`✅ Server berjalan di http://localhost:${PORT}`);
  });
}