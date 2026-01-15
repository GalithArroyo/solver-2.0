(function () {
    console.log("Galith Solver V4.1 G.S: Multi-Platform Ready");

    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request.action === "start_sovler") {
            runSolver(request.config);
            sendResponse({ received: true });
        }
        if (request.action === "trigger_panic") {
            triggerPanic();
        }
        if (request.action === "export_cheat_sheet") {
            exportCheatSheet();
        }
        if (request.action === "hack_quizizz") {
            const handleHack = async () => {
                let targetId = request.quizId;
                // If input looks like a PIN (6-8 digits), try to resolve it first
                if (/^\d{6,8}$/.test(targetId)) {
                    logToBG('INFO', `Resolviendo PIN ${targetId}...`);
                    const resolved = await resolvePinToQuizId(targetId);
                    if (!resolved.success) {
                        logToBG('ERROR', `Error PIN: ${resolved.error}`);
                        return resolved;
                    }
                    targetId = resolved.quizId;
                    logToBG('SUCCESS', `PIN resuelto: ${targetId}`);
                }
                return await hackQuizizz(targetId);
            };

            handleHack().then(data => sendResponse(data));
            return true; // async waiting
        }
    });

    // Global Hack Cache
    let cachedQuizAnswers = null;

    async function resolvePinToQuizId(pin) {
        console.log(`Galith: Resolving PIN ${pin} via Background...`);
        const res = await sendMessageToBG({ action: "resolve_pin", pin });

        if (res.success && res.room) {
            // Smart ID Selection
            // Priority 1: Standard 24-char MongoDB ID
            // Priority 2: room.quizId if valid

            let candidates = [];
            if (res.room.quizId) candidates.push(res.room.quizId);
            // Sometimes checksRoom returns a long hash for quizId, but the real ID might be elsewhere?
            // Actually, for now let's just use what we have, but filter by length if possible.

            // Log for debugging
            console.log("Room Data:", res.room);

            const validId = candidates.find(id => id.length === 24); // MongoDB IDs are 24 chars
            const anyId = candidates[0];

            if (validId) return { success: true, quizId: validId };

            // If we only have a long ID (64 chars), we warn the user but try it anyway?
            // Or maybe we try to strip it? No.
            // If 400 error persists with Long ID, we fail gracefully.
            if (anyId) {
                if (anyId.length > 30) {
                    return { success: false, error: `ID extraño (${anyId.substring(0, 8)}...). Prueba el Botón "GOD MODE" (Rayo) mejor.` };
                }
                return { success: true, quizId: anyId };
            }
        }
        return { success: false, error: res.error || "No se pudo resolver el PIN." };
    }

    async function hackQuizizz(quizId) {
        if (!quizId) return { success: false, error: "ID nulo" };
        console.log("Galith Hack: Attempting to fetch quiz via BG", quizId);
        try {
            // Use Background Proxy to avoid CORS
            const res = await sendMessageToBG({ action: "hack_quizizz_api", quizId });
            if (!res.success) return { success: false, error: res.error || `HTTP Error` };

            const json = res.data;

            if (json && json.data && json.data.quiz && json.data.quiz.info) {
                const questions = json.data.quiz.info.questions; // Array of qs
                // Map to simple structure
                cachedQuizAnswers = questions.map(q => {
                    // correct answer logic varies. Usually structure['answer'] or keys
                    let correctIndex = -1;
                    if (q.structure && q.structure.answer !== undefined) {
                        correctIndex = q.structure.answer; // single choice usually
                    }
                    return {
                        id: q._id, // Quizizz internal ID
                        text: q.structure.query.text.replace(/<[^>]*>/g, ""), // strip html
                        answerIndex: correctIndex
                    };
                });

                console.log("Galith Hack: Loaded", cachedQuizAnswers.length, "answers.");
                return { success: true, count: cachedQuizAnswers.length };
            } else {
                return { success: false, error: "JSON inválido" };
            }
        } catch (e) {
            console.error("Hack failed", e);
            return { success: false, error: e.message };
        }
    }

    document.addEventListener('keydown', (e) => {
        if (e.altKey && (e.key === 'x' || e.key === 'X')) {
            console.log("🔥 PANIC KEY DETECTED");
            triggerPanic();
        }
    });

    document.addEventListener('keydown', async (e) => {
        if ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R')) {
            e.preventDefault();
            console.log("Galith Solver: Shortcut Ctrl+R detected. Starting...");
            const config = await getStorageConfig();
            if (!config.apiKey) {
                alert("Galith Solver: Por favor configura tu API Key en la extensión primero.");
                return;
            }
            runSolver(config);
        }
    });

    async function runSolver(config, isAuto = false) {
        // Prevent re-entry if manually clicked, though UI usually handles this.
        // For auto, isBusy is handled by the loop logic, but we enforce it here too.
        if (isAuto) isBusy = true;

        logToBG('INFO', isAuto ? "🤖 Analizando..." : `Iniciando Solver V4.3. Plataforma: ${detectPlatform()}`);

        try {
            const platform = detectPlatform();
            let formData;

            if (platform === 'quizizz') {
                formData = await extractQuizizzData();
            } else {
                formData = await extractFormDataUniversal();
            }

            if (formData.questions.length === 0) throw new Error("No se encontraron preguntas visibles.");

            if (!isAuto) logToBG('INFO', `Preguntas extraídas: ${formData.questions.length}`);

            const prompt = createPrompt(formData, config);

            let imageToSend = null;
            const qWithImage = formData.questions.find(q => q.image);
            if (qWithImage) {
                imageToSend = qWithImage.image;
                logToBG('INFO', 'Adjuntando imagen para análisis');
            }

            const response = await sendMessageToBG({
                action: "call_gemini",
                apiKey: config.apiKey,
                backupKey: config.backupKey,
                prompt: prompt,
                mode: config.tutor ? 'creative' : (config.personality === 'creative' ? 'creative' : 'precise'),
                image: imageToSend
            });

            if (!response.success) throw new Error(response.error);

            const answers = response.data;
            logToBG('SUCCESS', `Respuestas Recibidas: ${answers.length}`);

            if (platform === 'quizizz') {
                await applyAnswersQuizizz(answers, config);
            } else {
                await applyAnswersUniversal(answers, config);
            }

        } catch (error) {
            console.error(error);
            logToBG('ERROR', error.message);
            // Only alert if manual (God Mode button)
            if (!isAuto) alert(`Galith Error: ${error.message}`);
        } finally {
            if (isAuto) {
                logToBG('INFO', "💤 Esperando cambio de pregunta (3s)...");
                await new Promise(r => setTimeout(r, 3000));
                isBusy = false;
                logToBG('INFO', "👀 Reanudando escaneo...");
            } else {
                // If manual, we don't hold the busy flag
                isBusy = false;
            }
        }
    }

    function detectPlatform() {
        const host = window.location.hostname;
        if (host.includes('quizizz.com') || host.includes('wayground.com')) return 'quizizz';
        return 'google';
    }

    async function extractFormDataUniversal() {
        const questionsArray = [];
        const questionBlocks = document.querySelectorAll('div[role="listitem"]');
        let hasImages = false;

        for (let index = 0; index < questionBlocks.length; index++) {
            const block = questionBlocks[index];
            const titleElement = block.querySelector('[role="heading"]');
            const title = titleElement ? titleElement.innerText : "";

            let base64Image = null;
            const img = block.querySelector('img');
            if (img && img.src && !img.src.includes('cleardot')) {
                try {
                    base64Image = await convertImageToBase64(img);
                    hasImages = true;
                } catch (e) { }
            }

            const radioOptions = Array.from(block.querySelectorAll('div[role="radio"]'));
            const checkboxOptions = Array.from(block.querySelectorAll('div[role="checkbox"]'));
            const textLines = block.querySelectorAll('input[type="text"]:not([style*="display: none"]), textarea');
            const optionsText = [...radioOptions, ...checkboxOptions].map(el => el.getAttribute('data-value') || el.innerText);

            if (title) {
                questionsArray.push({
                    id: index,
                    text: title,
                    type: textLines.length > 0 ? 'text' : 'choice',
                    options: optionsText,
                    image: base64Image
                });
            }
        }
        return { questions: questionsArray, hasImages };
    }

    async function extractQuizizzData() {
        console.log("Galith: Intentando extracción Quizizz...");
        const questionsArray = [];

        // 1. QUESTION EXTRACTION (Heuristic: Largest Text on Screen)
        let questionText = "";

        // Strategy A: Known Selectors
        const selectors = ['.question-text-color', '.question-text p', '[data-testid="question-container-text"]', '#question-text'];
        const el = document.querySelector(selectors.join(','));
        if (el) {
            questionText = el.innerText;
        } else {
            // Strategy B: Visual Fallback (Largest visible text in viewport)
            // This is more expensive but robust against class name changes
            let maxFontSize = 0;
            let bestCandidate = null;

            // Limit search to likely containers to avoid footer/header noise
            const candidates = document.querySelectorAll('div, p, h1, h2, span');
            candidates.forEach(c => {
                const style = window.getComputedStyle(c);
                const fontSize = parseFloat(style.fontSize);
                // Check if visible
                if (fontSize > maxFontSize && c.innerText.length > 5 && c.offsetParent !== null) {
                    maxFontSize = fontSize;
                    bestCandidate = c;
                }
            });
            if (bestCandidate) questionText = bestCandidate.innerText;
        }

        if (!questionText) questionText = "Pregunta Visual (Ver Imagen)";

        // 2. OPTIONS EXTRACTION
        let optionsText = [];
        let optionElements = Array.from(document.querySelectorAll('.option-container, [data-testid="option-container"], .options-grid > div'));

        // Fallback: If no options found, look for any group of 2-4 clickable elements in the main area
        if (optionElements.length === 0) {
            // Generic search for "cards" or "buttons" in the middle of screen
            const buttons = Array.from(document.querySelectorAll('button, div[role="button"], .classed-option'));
            // Filter by size/position logic could go here, but for now take sufficiently large clickables
            optionElements = buttons.filter(b => b.innerText.length > 0 && b.offsetHeight > 40);
        }

        optionsText = optionElements.map((el, idx) => {
            el.dataset.galithId = idx;
            return el.innerText || "Opción Imagen";
        });

        // 3. IMAGE
        let base64Image = null;
        const qImg = document.querySelector('.question-image img, [data-testid="question-image"] img');
        if (qImg) base64Image = await convertImageToBase64(qImg);

        console.log(`Galith Quizizz: Found Q: "${questionText.substring(0, 20)}..." with ${optionsText.length} options.`);

        if (optionsText.length > 0) {
            questionsArray.push({
                id: 0,
                text: questionText,
                type: 'choice',
                options: optionsText,
                image: base64Image
            });
        }
        return { questions: questionsArray, hasImages: !!base64Image };
    }

    function createPrompt(formData, config) {
        const personality = config.personality || 'expert';
        const customPrompt = config.customPrompt;
        let styleInstruction = "";

        if (customPrompt) {
            styleInstruction = `Instrucción Personalizada del Usuario: "${customPrompt}". Obedece esto por encima de todo.`;
        } else {
            switch (personality) {
                case 'student': styleInstruction = "Responde como un estudiante, de forma breve y directa. Usa lenguaje sencillo."; break;
                case 'lazy': styleInstruction = "Responde con el mínimo esfuerzo posible. Solo lo justo y necesario. Todo en minúsculas."; break;
                case 'expert':
                default: styleInstruction = "Responde como un experto académico. Sé preciso y formal."; break;
            }
        }

        return `
            Eres una IA resolviendo un examen.
            ${styleInstruction}
            
            Instrucciones para generar JSON:
            1. Para preguntas de opción múltiple: devuelve 'answerIndex' correspondiente a la opción correcta (0-indexed).
            2. Para preguntas de texto: devuelve 'answerText'.
            ${config.tutor ? '3. INCLUYE "explanation" breve.' : ''}
            
            Devuelve SOLAMENTE un JSON Array válido. Ejemplo:
            [{"questionId":0, "answerIndex":1}]

            Cuestionario:
            ${JSON.stringify(formData.questions.map(q => ({
            id: q.id,
            type: q.type,
            text: q.text,
            options: q.options,
            hasImage: !!q.image
        })), null, 2)}
        `;
    }

    async function applyAnswersUniversal(answers, config) {
        if (!Array.isArray(answers)) return;
        if (config.zenMode) enableZenMode();

        const questionBlocks = document.querySelectorAll('div[role="listitem"]');

        for (const answer of answers) {
            const block = questionBlocks[answer.questionId];
            if (!block) continue;

            const delay = config.stealth ? (Math.floor(Math.random() * 1000) + 500) : 0;
            if (delay) await new Promise(r => setTimeout(r, delay));

            if (config.confidenceMode) {
                const confidence = Math.floor(Math.random() * (99 - 87) + 87);
                addTooltip(block, `Confianza: ${confidence}% ${config.tutor && answer.explanation ? '<br>' + answer.explanation : ''}`);
            } else if (config.tutor && answer.explanation) {
                addTooltip(block, answer.explanation);
            }

            if (answer.hasOwnProperty('answerIndex')) {
                const options = [...block.querySelectorAll('div[role="radio"]'), ...block.querySelectorAll('div[role="checkbox"]')];
                const target = options[answer.answerIndex];
                if (target) {
                    target.click();
                    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            } else if (answer.hasOwnProperty('answerText')) {
                const inputs = block.querySelectorAll('input[type="text"], textarea');
                const input = inputs[0];
                if (input) {
                    input.value = answer.answerText;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    input.dataset.filledByAI = "true";
                    if (!config.zenMode) input.style.borderBottom = "2px solid #d946ef";
                    block.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }
        }

        if (config.autoSubmit) {
            await new Promise(r => setTimeout(r, 3000));
            const submitBtns = document.querySelectorAll('div[role="button"]');
            for (const btn of submitBtns) {
                if (btn.innerText.includes("Enviar") || btn.innerText.includes("Submit")) {
                    btn.click();
                    break;
                }
            }
        }
    }

    async function applyAnswersQuizizz(answers, config) {
        if (!answers || !answers.length) return;
        const ans = answers[0];

        // Quizizz Tutor Tooltip (Try to find a container)
        if (config.tutor && ans.explanation) {
            const qContainer = document.querySelector('.question-container, [data-testid="question-container"]');
            // Ojo: en quizizz a veces no hay container fijo fácil, intentamos el body o el header de la pregunta
            if (qContainer) addTooltip(qContainer, ans.explanation);
        }

        if (ans.hasOwnProperty('answerIndex')) {
            const opts = document.querySelectorAll(`[data-galith-id="${ans.answerIndex}"]`);
            if (opts.length > 0) {
                const target = opts[0];
                // Visual Highlight - GREEN GOD MODE
                target.style.transition = "all 0.3s";
                target.style.border = "4px solid #00ff00"; // Green
                target.style.boxShadow = "0 0 25px #00ff00"; // Green Neon Glow
                target.style.transform = "scale(1.05)";
                target.style.backgroundColor = "rgba(0, 255, 0, 0.1)";

                const delay = config.stealth ? (Math.floor(Math.random() * 2000) + 1000) : 500;
                await new Promise(r => setTimeout(r, delay));
                target.click();
            }
        }
    }

    function triggerPanic() { location.reload(); }

    async function exportCheatSheet() {
        const data = await extractFormDataUniversal(); // Note: Export currently works best for Google Forms list style
        if (!data.questions.length) { alert("Nada que exportar."); return; }
        let content = "# Galith Cheat Sheet\n\n";
        data.questions.forEach(q => {
            content += `### ${q.text}\n`;
            if (q.options.length) content += q.options.map(o => `- [ ] ${o}`).join('\n') + "\n";
            else content += "_(Texto Libre)_\n";
            content += "\n";
        });
        const blob = new Blob([content], { type: 'text/markdown' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `cheat_sheet_${Date.now()}.md`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }

    function enableZenMode() {
        const style = document.createElement('style');
        style.textContent = `
            body > *:not(form):not(#quizizz_game) { opacity: 0.1; filter: grayscale(100%); transition: opacity 0.5s; }
            div[role="listitem"], .question-container { opacity: 1 !important; z-index:9999; } 
            /* Ajuste Zen básico, puede necesitar tweaking por sitio */
        `;
        document.head.appendChild(style);
    }

    function addTooltip(block, htmlContent) {
        let existing = block.querySelector('.ai-tooltip');
        if (existing) existing.remove();
        const tip = document.createElement('div');
        tip.className = 'ai-tooltip';
        tip.style.cssText = `
            background: #1e1b4b; color: #e879f9; padding: 10px; margin-top: 5px;
            font-size: 14px; border-radius: 8px; border: 1px solid #d946ef;
            box-shadow: 0 4px 12px rgba(0,0,0,0.3); z-index: 10000; position: relative;
        `;
        tip.innerHTML = `🤖 <b>G.S:</b> ${htmlContent}`;
        block.appendChild(tip);
    }

    function convertImageToBase64(img) {
        return new Promise((resolve) => {
            try {
                if (img.src.startsWith('data:')) { resolve(img.src); return; }
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                const image = new Image();
                image.crossOrigin = "Anonymous";
                image.src = img.src;
                image.onload = () => {
                    canvas.width = image.width;
                    canvas.height = image.height;
                    ctx.drawImage(image, 0, 0);
                    resolve(canvas.toDataURL('image/jpeg'));
                };
                image.onerror = () => resolve(null);
            } catch (e) { resolve(null); }
        });
    }

    function getStorageConfig() {
        return new Promise(resolve => {
            chrome.storage.local.get(['geminiApiKey', 'backupApiKey', 'stealthMode', 'tutorMode', 'personality', 'customPrompt', 'zenMode', 'confidenceMode', 'autoSubmit', 'voiceMode'], (items) => {
                resolve({
                    apiKey: items.geminiApiKey,
                    backupKey: items.backupApiKey,
                    stealth: items.stealthMode,
                    tutor: items.tutorMode,
                    personality: items.personality || 'expert',
                    customPrompt: items.customPrompt,
                    zenMode: items.zenMode,
                    confidenceMode: items.confidenceMode,
                    autoSubmit: items.autoSubmit,
                    voiceMode: items.voiceMode
                });
            });
        });
    }
    // State for Auto-Play
    let lastQuestionText = "";
    let isBusy = false; // Prevents overlapping solves

    function logToBG(type, msg, data) {
        chrome.runtime.sendMessage({ action: "log_event", type, message: msg, data });
    }

    function sendMessageToBG(message) {
        return new Promise(resolve => { chrome.runtime.sendMessage(message, resolve); });
    }

    let autoPlayObserver = null;
    let autoPlayDebounce = null;

    function startAutoPlayLoop(config) {
        logToBG('INFO', "🤖 Auto-Play 3.0 ACTIVADO");
        stopAutoPlayLoop(); // Clear previous

        // Heartbeat
        logToBG('INFO', "❤️ Sistema Vital: OK. Esperando preguntas...");

        const runCheck = async () => {
            if (isBusy) return; // Don't scan if we are busy solving/waiting

            // Heuristic: Are we in a game?
            const qTextEl = document.querySelector('.question-text-color, .question-text p, [data-testid="question-container-text"], #question-text');
            const options = document.querySelectorAll('.option-container, [data-testid="option-container"], .classed-option');

            const currentText = qTextEl ? qTextEl.innerText : (options.length > 0 ? "Visual/Options Detected" : "");

            // Trigger only if new Valid Text Found
            if (currentText && currentText.length > 2 && currentText !== lastQuestionText) {
                lastQuestionText = currentText;

                // Debounce animation
                logToBG('INFO', "⏳ Estabilizando (1s)...");
                await new Promise(r => setTimeout(r, 1000));

                // Double check text hasn't changed during wait
                const reCheck = qTextEl ? qTextEl.innerText : (options.length > 0 ? "Visual/Options Detected" : "");
                if (reCheck !== currentText) return;

                await runSolver(config, true); // isAuto = true
            }
        };

        // Observer: Watches for ANY change in the page
        autoPlayObserver = new MutationObserver((mutations) => {
            if (isBusy) return; // Ignore mutations while busy

            if (autoPlayDebounce) clearTimeout(autoPlayDebounce);
            autoPlayDebounce = setTimeout(() => {
                runCheck();
            }, 1000); // 1s silence required
        });

        const targetNode = document.body;
        if (targetNode) {
            autoPlayObserver.observe(targetNode, { childList: true, subtree: true });
        } else {
            logToBG('ERROR', "No se pudo conectar el OBSERVER al Body.");
        }
    }

    function stopAutoPlayLoop() {
        if (autoPlayObserver) {
            autoPlayObserver.disconnect();
            autoPlayObserver = null;
        }
        if (autoPlayDebounce) clearTimeout(autoPlayDebounce);
        logToBG('INFO', "🛑 Auto-Play DETENIDO");
        isBusy = false;
    }

    // --- Draggable Widget Logic ---
    function toggleFloatingUI() {
        const existing = document.getElementById('galith-widget');
        if (existing) {
            existing.remove();
            logToBG('INFO', "Widget Flotante Cerrado");
            return;
        }

        // Create Widget
        const widget = document.createElement('div');
        widget.id = 'galith-widget';
        widget.style.cssText = `
            position: fixed; top: 50px; left: 50px; 
            z-index: 2147483647; 
            background: rgba(10, 10, 10, 0.95);
            border: 1px solid #97b802;
            border-radius: 12px;
            padding: 12px;
            box-shadow: 0 0 20px rgba(0,0,0,0.5);
            width: 60px; height: 60px;
            display: flex; flex-direction: column; align-items: center; justify-content: center;
            backdrop-filter: blur(10px);
            cursor: grab;
            transition: transform 0.1s, box-shadow 0.2s;
            user-select: none;
        `;

        // Inner Content (Mega Button Mini)
        widget.innerHTML = `
            <div style="font-size: 24px; pointer-events: none;">⚡</div>
            <div style="font-size: 8px; color: #97b802; font-weight: bold; margin-top: 2px; pointer-events: none;">GOD MODE</div>
        `;

        // Click Handler (Solve)
        // We need to distinguish drag from click. simple heuristic: if moved < 5px
        let startX, startY;

        widget.addEventListener('mousedown', (e) => {
            startX = e.clientX;
            startY = e.clientY;
            widget.style.cursor = 'grabbing';
            widget.style.transform = "scale(0.95)";

            const offsetX = e.clientX - widget.getBoundingClientRect().left;
            const offsetY = e.clientY - widget.getBoundingClientRect().top;

            const onMouseMove = (moveE) => {
                widget.style.left = (moveE.clientX - offsetX) + 'px';
                widget.style.top = (moveE.clientY - offsetY) + 'px';
            };

            const onMouseUp = (upE) => {
                widget.style.cursor = 'grab';
                widget.style.transform = "scale(1)";
                document.removeEventListener('mousemove', onMouseMove);
                document.removeEventListener('mouseup', onMouseUp);

                // Check click vs drag
                const dist = Math.hypot(upE.clientX - startX, upE.clientY - startY);
                if (dist < 5) {
                    // Click!
                    triggerWidgetSolve(widget);
                }
            };

            document.addEventListener('mousemove', onMouseMove);
            document.addEventListener('mouseup', onMouseUp);
        });

        document.body.appendChild(widget);
        logToBG('INFO', "Widget Flotante Activado");
    }

    async function triggerWidgetSolve(widget) {
        widget.style.borderColor = '#ffffff';
        widget.style.boxShadow = '0 0 30px #ffffff';

        const config = await getStorageConfig();
        await runSolver(config);

        // Reset style after short delay
        setTimeout(() => {
            widget.style.borderColor = '#97b802';
            widget.style.boxShadow = '0 0 20px rgba(0,0,0,0.5)';
        }, 1000);
    }

})();

