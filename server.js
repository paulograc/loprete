require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const https = require('https');
const http = require('http');

const app = express();
const PORT = process.env.PORT || 3000;

// Mercado Pago config
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || 'YOUR_MERCADO_PAGO_ACCESS_TOKEN';
const MP_EMAIL = process.env.MP_EMAIL || 'pauloloprete14@gmail.com';
const SITE_URL = process.env.SITE_URL || 'https://ia-ebook-paulo-graciano.netlify.app';
const BACKEND_URL = process.env.BACKEND_URL || '';
const WHATSAPP_NUMBER = process.env.WHATSAPP_NUMBER || '5511931528235';

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static files
app.use('/ebooks', express.static(path.join(__dirname, 'public', 'ebooks')));
app.use(express.static(path.join(__dirname, 'public')));

// In-memory purchase store (use a real DB in production)
const purchases = new Map();

// ===== CREATE CHECKOUT PREFERENCE (Mercado Pago) =====
app.post('/api/create-checkout', async (req, res) => {
    try {
        const { name, email } = req.body;

        if (!name || !email) {
            return res.status(400).json({ error: 'Nome e email são obrigatórios' });
        }

        const backendUrl = BACKEND_URL || `https://${req.get('host')}`;

        const preference = {
            items: [{
                id: 'ebook-ia-avancado',
                title: 'Ebook: Inteligência Artificial do ZERO ao Avançado',
                description: '54+ capítulos, 100+ ferramentas de IA, 10 projetos práticos. O ebook mais completo sobre IA em Português.',
                unit_price: 19.90,
                quantity: 1,
                currency_id: 'BRL',
                category_id: 'digital_book'
            }],
            payer: {
                name: name,
                email: email
            },
            back_urls: {
                success: `${backendUrl}/pagamento-sucesso`,
                failure: `${backendUrl}/pagamento-falha`,
                pending: `${backendUrl}/pagamento-pendente`
            },
            auto_return: 'approved',
            external_reference: `ebook_${Date.now()}_${email.replace(/[^a-zA-Z0-9]/g, '_')}`,
            notification_url: `${backendUrl}/api/webhook`,
            statement_descriptor: 'PAULO GRACIANO IA',
            binary_mode: true
        };

        const response = await fetch('https://api.mercadopago.com/checkout/preferences', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${MP_ACCESS_TOKEN}`
            },
            body: JSON.stringify(preference)
        });

        const data = await response.json();

        if (data.id) {
            // Store purchase info
            purchases.set(data.external_reference, {
                name,
                email,
                preferenceId: data.id,
                status: 'pending',
                createdAt: new Date().toISOString()
            });

            // Send WhatsApp notification to seller
            sendWhatsAppNotification(
                `Nova compra! ${name} (${email}) - R$ 19,90 - Ebook IA. Link: ${data.init_point}`
            );

            return res.json({
                checkoutUrl: data.init_point,
                checkoutUrlSandbox: data.sandbox_init_point,
                preferenceId: data.id
            });
        } else {
            console.error('Mercado Pago error:', data);
            return res.status(500).json({ error: 'Erro ao criar pagamento', details: data });
        }
    } catch (error) {
        console.error('Checkout error:', error);
        return res.status(500).json({ error: 'Erro interno do servidor' });
    }
});

// ===== MERCADO PAGO WEBHOOK =====
app.post('/api/webhook', async (req, res) => {
    try {
        const { type, data } = req.body;

        if (type === 'payment') {
            const paymentId = data.id;

            // Get payment details
            const response = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
                headers: {
                    'Authorization': `Bearer ${MP_ACCESS_TOKEN}`
                }
            });

            const payment = await response.json();

            if (payment.status === 'approved') {
                const extRef = payment.external_reference;

                // Update purchase status
                const purchase = purchases.get(extRef);
                if (purchase) {
                    purchase.status = 'approved';
                    purchase.paymentId = paymentId;
                    purchases.set(extRef, purchase);

                    // Send WhatsApp notification
                    sendWhatsAppNotification(
                        `✅ PAGAMENTO APROVADO!\n\nCliente: ${purchase.name}\nEmail: ${purchase.email}\nValor: R$ 19,90\nID: ${paymentId}\n\nEntregue o ebook automaticamente!`
                    );
                }
            }
        }

        res.sendStatus(200);
    } catch (error) {
        console.error('Webhook error:', error);
        res.sendStatus(200); // Always return 200 to Mercado Pago
    }
});

// ===== PAYMENT SUCCESS PAGE =====
app.get('/pagamento-sucesso', (req, res) => {
    const paymentId = req.query.payment_id;
    const externalRef = req.query.external_reference;

    res.send(getSuccessPageHtml(paymentId, externalRef));
});

// ===== PAYMENT FAILURE PAGE =====
app.get('/pagamento-falha', (req, res) => {
    res.send(getFailurePageHtml());
});

// ===== PAYMENT PENDING PAGE =====
app.get('/pagamento-pendente', (req, res) => {
    res.send(getPendingPageHtml());
});

// ===== DOWNLOAD ENDPOINT =====
app.get('/download/:token', (req, res) => {
    const { token } = req.params;
    const format = req.query.format || 'pdf';

    // In production, validate the token
    const filePath = path.join(__dirname, 'public', 'ebooks',
        format === 'epub'
            ? 'Inteligencia_Artificial_do_ZERO_ao_Avancado.epub'
            : 'Inteligencia_Artificial_do_ZERO_ao_Avancado.pdf'
    );

    res.download(filePath, (err) => {
        if (err) {
            console.error('Download error:', err);
            // Serve a message if file not found
            res.status(404).send('Arquivo não encontrado. Entre em contato: contato@paulograciano.com.br');
        }
    });
});

// ===== DOWNLOAD PAGE =====
app.get('/download-page', (req, res) => {
    const token = req.query.token || 'demo';
    const name = req.query.name || 'Cliente';
    res.send(getDownloadPageHtml(token, name));
});

// ===== SIMPLE DOWNLOAD (after redirect from Mercado Pago) =====
app.get('/download-ebook', (req, res) => {
    const name = req.query.name || 'Cliente';
    const email = req.query.email || '';
    const paymentId = req.query.payment_id || '';

    // Send WhatsApp notification for download
    sendWhatsAppNotification(
        `📥 Download realizado!\nCliente: ${name}\nEmail: ${email}\nPayment ID: ${paymentId}`
    );

    res.send(getDownloadPageHtml(paymentId || 'direct', name));
});

// ===== WHATSAPP NOTIFICATION =====
function sendWhatsAppNotification(message) {
    const encodedMessage = encodeURIComponent(message);
    const whatsappUrl = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodedMessage}`;

    console.log(`\n📱 WHATSAPP NOTIFICATION:\n${whatsappUrl}\n`);

    // Try to send via a webhook/API if configured
    if (process.env.WEBHOOK_URL) {
        fetch(process.env.WEBHOOK_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message,
                phone: WHATSAPP_NUMBER,
                timestamp: new Date().toISOString()
            })
        }).catch(err => console.error('Webhook error:', err));
    }

    return whatsappUrl;
}

// ===== API: Get purchase status =====
app.get('/api/purchase/:ref', (req, res) => {
    const purchase = purchases.get(req.params.ref);
    if (purchase) {
        res.json(purchase);
    } else {
        res.status(404).json({ error: 'Compra não encontrada' });
    }
});

// ===== HEALTH CHECK =====
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ===== HTML PAGES =====

function getSuccessPageHtml(paymentId, externalRef) {
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Pagamento Aprovado! — Ebook IA</title>
    <meta name="robots" content="noindex, nofollow">
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700;900&family=Space+Grotesk:wght@700;900&display=swap" rel="stylesheet">
    <style>
        * { margin:0; padding:0; box-sizing:border-box; }
        body { font-family:'Inter',sans-serif; background:#050520; color:#fff; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:20px; }
        .card { max-width:550px; width:100%; background:#0a0a30; border:2px solid #00ff88; border-radius:20px; padding:50px 40px; text-align:center; }
        .icon { font-size:80px; margin-bottom:20px; animation:bounce .6s; }
        @keyframes bounce{0%{transform:scale(0)}50%{transform:scale(1.2)}100%{transform:scale(1)}}
        h1 { font-family:'Space Grotesk'; font-size:28px; margin-bottom:10px; }
        h1 span { color:#00ff88; }
        .subtitle { color:#a0a0c0; margin-bottom:30px; font-size:16px; }
        .dl-buttons { display:flex; flex-direction:column; gap:12px; margin-bottom:30px; }
        .dl-btn { display:flex; align-items:center; gap:15px; padding:18px; background:rgba(0,255,136,0.05); border:2px solid rgba(0,255,136,0.3); border-radius:12px; text-decoration:none; color:#fff; transition:all .3s; }
        .dl-btn:hover { border-color:#00ff88; background:rgba(0,255,136,0.1); transform:translateY(-2px); }
        .dl-btn .emoji { font-size:32px; }
        .dl-btn .info { text-align:left; flex:1; }
        .dl-btn .info strong { display:block; font-size:15px; margin-bottom:2px; }
        .dl-btn .info span { font-size:12px; color:#6060a0; }
        .dl-btn .arrow { color:#00ff88; font-size:18px; }
        .support { background:rgba(0,210,255,0.05); border:1px solid rgba(0,210,255,0.2); border-radius:10px; padding:15px; }
        .support p { font-size:13px; color:#a0a0c0; }
        .support a { color:#00d2ff; text-decoration:none; font-weight:600; }
        .payment-id { font-size:11px; color:#6060a0; margin-top:15px; }
    </style>
</head>
<body>
    <div class="card">
        <div class="icon">🎉</div>
        <h1>Pagamento <span>Aprovado!</span></h1>
        <p class="subtitle">Seu ebook está pronto para download!</p>

        <div class="dl-buttons">
            <a href="/download-ebook?name=${encodeURIComponent('Cliente')}&email=&payment_id=${paymentId || 'direct'}&format=pdf" class="dl-btn">
                <span class="emoji">📄</span>
                <div class="info">
                    <strong>Download em PDF</strong>
                    <span>Funciona em qualquer dispositivo</span>
                </div>
                <span class="arrow">⬇</span>
            </a>
            <a href="/download-ebook?name=${encodeURIComponent('Cliente')}&email=&payment_id=${paymentId || 'direct'}&format=epub" class="dl-btn">
                <span class="emoji">📚</span>
                <div class="info">
                    <strong>Download em EPUB</strong>
                    <span>Ideal para e-readers</span>
                </div>
                <span class="arrow">⬇</span>
            </a>
        </div>

        <div class="support">
            <p>Dúvidas? Entre em contato:</p>
            <p><a href="mailto:contato@paulograciano.com.br">contato@paulograciano.com.br</a></p>
        </div>
        <p class="payment-id">Payment ID: ${paymentId || 'N/A'}</p>
    </div>
</body>
</html>`;
}

function getFailurePageHtml() {
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Pagamento não concluído — Ebook IA</title>
    <meta name="robots" content="noindex, nofollow">
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700;900&family=Space+Grotesk:wght@700;900&display=swap" rel="stylesheet">
    <style>
        * { margin:0; padding:0; box-sizing:border-box; }
        body { font-family:'Inter',sans-serif; background:#050520; color:#fff; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:20px; }
        .card { max-width:500px; width:100%; background:#0a0a30; border:2px solid #e94560; border-radius:20px; padding:50px 40px; text-align:center; }
        .icon { font-size:80px; margin-bottom:20px; }
        h1 { font-family:'Space Grotesk'; font-size:24px; margin-bottom:10px; color:#e94560; }
        .subtitle { color:#a0a0c0; margin-bottom:30px; }
        .retry-btn { display:inline-block; background:linear-gradient(135deg,#e94560,#ff6b6b); color:#fff; text-decoration:none; padding:16px 40px; border-radius:50px; font-weight:800; font-size:16px; transition:all .3s; }
        .retry-btn:hover { transform:translateY(-3px); box-shadow:0 8px 30px rgba(233,69,96,0.4); }
        .back { display:block; margin-top:15px; color:#6060a0; text-decoration:none; font-size:14px; }
    </style>
</head>
<body>
    <div class="card">
        <div class="icon">😔</div>
        <h1>Pagamento não concluído</h1>
        <p class="subtitle">Não se preocupe! Você pode tentar novamente.</p>
        <a href="${SITE_URL}" class="retry-btn">Tentar Novamente</a>
        <a href="${SITE_URL}" class="back">← Voltar ao site</a>
    </div>
</body>
</html>`;
}

function getPendingPageHtml() {
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Pagamento Pendente — Ebook IA</title>
    <meta name="robots" content="noindex, nofollow">
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700;900&family=Space+Grotesk:wght@700;900&display=swap" rel="stylesheet">
    <style>
        * { margin:0; padding:0; box-sizing:border-box; }
        body { font-family:'Inter',sans-serif; background:#050520; color:#fff; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:20px; }
        .card { max-width:500px; width:100%; background:#0a0a30; border:2px solid #f0a500; border-radius:20px; padding:50px 40px; text-align:center; }
        .icon { font-size:80px; margin-bottom:20px; }
        h1 { font-family:'Space Grotesk'; font-size:24px; margin-bottom:10px; color:#f0a500; }
        .subtitle { color:#a0a0c0; margin-bottom:20px; line-height:1.6; }
        .back { display:inline-block; background:linear-gradient(135deg,#00d2ff,#7b2ff7); color:#fff; text-decoration:none; padding:14px 35px; border-radius:50px; font-weight:800; }
    </style>
</head>
<body>
    <div class="card">
        <div class="icon">⏳</div>
        <h1>Pagamento Pendente</h1>
        <p class="subtitle">Seu pagamento está sendo processado.<br>Se pagou via PIX, aguarde a confirmação.<br>Você receberá o ebook por email assim que for aprovado!</p>
        <a href="${SITE_URL}" class="back">Voltar ao site</a>
    </div>
</body>
</html>`;
}

function getDownloadPageHtml(token, name) {
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Download Ebook — IA do ZERO ao Avançado</title>
    <meta name="robots" content="noindex, nofollow">
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700;900&family=Space+Grotesk:wght@700;900&display=swap" rel="stylesheet">
    <style>
        * { margin:0; padding:0; box-sizing:border-box; }
        body { font-family:'Inter',sans-serif; background:#050520; color:#fff; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:20px; }
        .card { max-width:550px; width:100%; background:#0a0a30; border:2px solid #00ff88; border-radius:20px; padding:50px 40px; text-align:center; }
        .icon { font-size:80px; margin-bottom:20px; animation:bounce .6s; }
        @keyframes bounce{0%{transform:scale(0)}50%{transform:scale(1.2)}100%{transform:scale(1)}}
        h1 { font-family:'Space Grotesk'; font-size:26px; margin-bottom:5px; }
        h1 span { color:#00ff88; }
        .greeting { color:#a0a0c0; margin-bottom:30px; font-size:16px; }
        .features { text-align:left; margin:20px 0 30px; padding:0 10px; }
        .features li { list-style:none; padding:6px 0; font-size:14px; color:#a0a0c0; }
        .features li::before { content:'✓ '; color:#00ff88; font-weight:700; }
        .dl-buttons { display:flex; flex-direction:column; gap:12px; margin-bottom:25px; }
        .dl-btn { display:flex; align-items:center; gap:15px; padding:18px; border:2px solid; border-radius:12px; text-decoration:none; color:#fff; transition:all .3s; }
        .dl-btn.pdf { border-color:rgba(233,69,96,0.4); background:rgba(233,69,96,0.05); }
        .dl-btn.epub { border-color:rgba(0,210,255,0.4); background:rgba(0,210,255,0.05); }
        .dl-btn:hover { transform:translateY(-2px); }
        .dl-btn.pdf:hover { border-color:#e94560; background:rgba(233,69,96,0.1); }
        .dl-btn.epub:hover { border-color:#00d2ff; background:rgba(0,210,255,0.1); }
        .dl-btn .emoji { font-size:32px; }
        .dl-btn .info { text-align:left; flex:1; }
        .dl-btn .info strong { display:block; font-size:15px; margin-bottom:2px; }
        .dl-btn .info span { font-size:12px; color:#6060a0; }
        .dl-btn .arrow { font-size:18px; }
        .dl-btn.pdf .arrow { color:#e94560; }
        .dl-btn.epub .arrow { color:#00d2ff; }
        .support { background:rgba(0,255,136,0.05); border:1px solid rgba(0,255,136,0.2); border-radius:10px; padding:15px; }
        .support p { font-size:13px; color:#a0a0c0; }
        .support a { color:#00ff88; text-decoration:none; font-weight:600; }
        .note { font-size:11px; color:#6060a0; margin-top:15px; }
    </style>
</head>
<body>
    <div class="card">
        <div class="icon">🎉</div>
        <h1>Seu ebook está <span>pronto!</span></h1>
        <p class="greeting">Obrigado pela compra, <strong>${name}</strong>!</p>

        <ul class="features">
            <li>54+ capítulos detalhados</li>
            <li>100+ ferramentas de IA</li>
            <li>10 projetos práticos com código</li>
            <li>Atualizações gratuitas</li>
        </ul>

        <div class="dl-buttons">
            <a href="/download/${token}?format=pdf" class="dl-btn pdf" onclick="trackDownload('pdf')">
                <span class="emoji">📄</span>
                <div class="info">
                    <strong>Download em PDF</strong>
                    <span>Funciona em qualquer dispositivo — ~2.4 MB</span>
                </div>
                <span class="arrow">⬇</span>
            </a>
            <a href="/download/${token}?format=epub" class="dl-btn epub" onclick="trackDownload('epub')">
                <span class="emoji">📚</span>
                <div class="info">
                    <strong>Download em EPUB</strong>
                    <span>Ideal para e-readers e tablets — ~365 KB</span>
                </div>
                <span class="arrow">⬇</span>
            </a>
        </div>

        <div class="support">
            <p>Dúvidas ou problemas? Entre em contato:</p>
            <p><a href="mailto:contato@paulograciano.com.br">contato@paulograciano.com.br</a></p>
            <p style="margin-top:8px; font-size:12px; color:#6060a0;">Garantia de 7 dias — Devolução integral</p>
        </div>
        <p class="note">Salve este link! Você pode baixar novamente a qualquer momento.</p>
    </div>
    <script>
        function trackDownload(format) {
            console.log('Download:', format);
        }
    </script>
</body>
</html>`;
}

// ===== START SERVER =====
app.listen(PORT, () => {
    console.log(`\n🚀 Servidor rodando na porta ${PORT}`);
    console.log(`📦 Backend URL: ${BACKEND_URL || `http://localhost:${PORT}`}`);
    console.log(`🌐 Site URL: ${SITE_URL}`);
    console.log(`📧 Email MP: ${MP_EMAIL}`);
    console.log(`📱 WhatsApp: ${WHATSAPP_NUMBER}`);
    console.log(`🔑 Mercado Pago: ${MP_ACCESS_TOKEN !== 'YOUR_MERCADO_PAGO_ACCESS_TOKEN' ? 'Configurado' : '⚠️ NÃO CONFIGURADO - coloque MP_ACCESS_TOKEN no .env'}`);
    console.log('');
});
