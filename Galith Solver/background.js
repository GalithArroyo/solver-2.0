// Background Service Worker for GalithFormSolver V3.0 Universal

// Sistema de Logs Centralizado
function log(type, message, data = null) {
    const timestamp = new Date().toISOString();
    const logEntry = { timestamp, type, message, data };

    console.log(`[${type}] ${message}`, data || '');

    // Guardar en storage para ver en el terminal del popup
    chrome.storage.local.get(['logs'], (result) => {
        const logs = result.logs || [];
        logs.push(logEntry);
        // Mantener solo los últimos 100 logs
        if (logs.length > 100) logs.shift();
        chrome.storage.local.set({ logs });
    });
}

// Escuchar mensajes
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "call_gemini") {
        handleAICall(request.apiKey, request.prompt, request.mode, request.image, request.backupKey)
            .then(response => sendResponse({ success: true, data: response }))
            .catch(error => {
                log('ERROR', 'Fallo en llamada a Gemini', error.message);
                sendResponse({ success: false, error: error.message });
            });
        return true; // Async response
    }

    if (request.action === "log_event") {
        log(request.type, request.message, request.data);
    }

    if (request.action === "hack_quizizz_api") {
        log('INFO', `PROXY: Fetching Quiz ${request.quizId}`);
        fetch(`https://quizizz.com/api/main/quiz/${request.quizId}`)
            .then(res => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then(data => sendResponse({ success: true, data }))
            .catch(err => sendResponse({ success: false, error: err.message }));
        return true; // Async
    }

    if (request.action === "resolve_pin") {
        log('INFO', `PROXY: Resolving PIN ${request.pin}`);
        fetch('https://game.quizizz.com/play-api/v5/checkRoom', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roomCode: request.pin })
        })
            .then(res => res.json())
            .then(json => {
                if (json && json.room && json.room.quizId) {
                    sendResponse({ success: true, quizId: json.room.quizId });
                } else {
                    sendResponse({ success: false, error: 'PIN Inválido' });
                }
            })
            .catch(err => sendResponse({ success: false, error: err.message }));
        return true; // Async
    }
});

// --- HYBRID AI SYSTEM (Gemini + OpenAI) ---

function detectProvider(key) {
    if (key.startsWith('sk-')) return 'openai';
    return 'gemini'; // Default fallback
}

// --- GEMINI LOGIC ---
async function getValidGeminiModel(apiKey) {
    try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`);
        if (!response.ok) throw new Error("Error fetching models");
        const data = await response.json();
        const priority = ['gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-pro'];
        const available = data.models.filter(m => m.supportedGenerationMethods?.includes("generateContent"))
            .map(m => m.name.replace('models/', ''));
        for (const p of priority) { if (available.includes(p)) return p; }
        return available[0] || 'gemini-1.5-flash';
    } catch (e) { return 'gemini-1.5-flash'; }
}

async function callGemini(key, prompt, mode, image) {
    const model = await getValidGeminiModel(key);
    const effectiveModel = image ? 'gemini-1.5-flash' : model;

    log('INFO', `🤖 Provider: GEMINI | Model: ${effectiveModel}`);

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${effectiveModel}:generateContent?key=${key}`;

    const contentParts = [{ text: prompt }];
    if (image) {
        contentParts.push({ inlineData: { mimeType: "image/jpeg", data: image.split(',')[1] } });
    }

    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{ parts: contentParts }],
            generationConfig: { temperature: mode === 'creative' ? 0.7 : 0.1 }
        })
    });

    if (!response.ok) {
        let errorMsg = `HTTP ${response.status}`;
        try { const err = await response.json(); errorMsg = err.error.message || errorMsg; } catch (e) { }

        // Quota Check
        if (response.status === 429 || errorMsg.includes('Quota') || errorMsg.includes('limit')) {
            throw new Error("QUOTA_EXCEEDED");
        }
        throw new Error(errorMsg);
    }

    const data = await response.json();
    return data.candidates[0].content.parts[0].text; // Raw text to be processed later
}

// --- OPENAI LOGIC ---
async function callOpenAI(key, prompt, mode, image) {
    // OpenAI doesn't need model fetching, we hardcode to efficient models
    const model = image ? 'gpt-4o-mini' : 'gpt-4o-mini'; // Using mini for speed/cost efficiency

    log('INFO', `🤖 Provider: OPENAI | Model: ${model}`);

    const messages = [{ role: "user", content: [] }];
    messages[0].content.push({ type: "text", text: prompt });

    if (image) {
        messages[0].content.push({
            type: "image_url",
            image_url: { url: image, detail: "low" } // "low" for speed
        });
    }

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${key}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            model: model,
            messages: messages,
            temperature: mode === 'creative' ? 0.7 : 0.1,
            max_tokens: 1000
        })
    });

    if (!response.ok) {
        let errorMsg = `HTTP ${response.status}`;
        try { const err = await response.json(); errorMsg = err.error.message || errorMsg; } catch (e) { }
        throw new Error(errorMsg);
    }

    const data = await response.json();
    return data.choices[0].message.content;
}

// --- ORCHESTRATOR ---
async function handleAICall(apiKey, prompt, mode, image = null, backupKey = null) {

    // Wrapper to route to correct provider
    const attemptCall = async (key, provider) => {
        if (provider === 'openai') {
            return await callOpenAI(key, prompt, mode, image);
        } else {
            return await callGemini(key, prompt, mode, image);
        }
    };

    // Retry wrapper
    const executeWithRetry = async (key, retries = 0, canDataSwap = false) => {
        const provider = detectProvider(key);
        try {
            return await attemptCall(key, provider);
        } catch (error) {
            log('WARN', `Fallo ${provider.toUpperCase()}: ${error.message}`);

            if (error.message === "QUOTA_EXCEEDED" && canDataSwap) {
                // If we have a backup, fail immediately to switch
                throw error;
            }

            if (error.message === "QUOTA_EXCEEDED" && retries < 3) {
                // Wait logic
                const waitMs = 5000 * (retries + 1);
                log('INFO', `⌛ Quota Hit. Esperando ${waitMs / 1000}s...`);
                await new Promise(r => setTimeout(r, waitMs));
                return executeWithRetry(key, retries + 1, false);
            }
            throw error;
        }
    };

    try {
        log('INFO', 'Intento 1: Key Principal');
        const rawText = await executeWithRetry(apiKey, 0, !!backupKey);
        return processResponseRaw(rawText);
    } catch (primaryError) {
        if (backupKey) {
            log('WARN', '⚠️ Activando RESPALDO...');
            try {
                const rawText = await executeWithRetry(backupKey, 0, false);
                return processResponseRaw(rawText);
            } catch (backupError) {
                // ANALIZAR SI ES ERROR DE CUOTA (Billing/Rate Limit)
                const isQuota = (err) => err.message.includes('Quota') || err.message.includes('quota') || err.message.includes('429') || err.message.includes('billing');

                if (isQuota(backupError)) {
                    log('WARN', '🛑 AMBAS APIs AGOTADAS. Iniciando espera...');

                    // Cuenta Regresiva Visual (60s)
                    for (let i = 60; i > 0; i--) {
                        log('INFO', `⏳ Recargando energía... ${i}s restantes.`);
                        await new Promise(r => setTimeout(r, 1000));
                    }

                    log('INFO', '♻️ Tiempo cumplido. Reintentando con Key Principal...');
                    // Retry everything from start (Primary)
                    return handleAICall(apiKey, prompt, mode, image, backupKey);
                }

                throw new Error(`CRITICAL: Ambas fallaron (P:${primaryError.message} | S:${backupError.message}). INTENTA CAMBIAR LAS KEYS.`);
            }
        }
        throw primaryError;
    }
}

function processResponseRaw(textResponse) {
    log('SUCCESS', 'Respuesta IA Recibida');
    let cleanText = textResponse.replace(/```json/g, '').replace(/```/g, '').trim();
    try {
        return JSON.parse(cleanText);
    } catch (e) {
        log('WARN', 'Respuesta no JSON', cleanText);
        return { text: cleanText, isRaw: true };
    }
}
