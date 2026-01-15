document.addEventListener('DOMContentLoaded', () => {
    // Referencias UI (Solo lo que existe en el HTML nuevo)
    const elements = {
        settingsTab: document.getElementById('settingsTab'),
        settingsBtn: document.getElementById('settingsBtn'),
        themeToggle: document.getElementById('themeToggle'),
        themeIcon: document.getElementById('themeIcon'),
        closeSettings: document.getElementById('closeSettings'),
        apiKeyInput: document.getElementById('apiKey'),
        backupKeyInput: document.getElementById('backupKey'),
        saveKeyBtn: document.getElementById('saveKeyBtn'),
        solveBtn: document.getElementById('solveBtn'),
        solveBtnQuizizz: document.getElementById('solveBtnQuizizz'),
        personaSelect: document.getElementById('personaSelect'),
        stealthMode: document.getElementById('stealthMode'),
        tutorMode: document.getElementById('tutorMode'),
        floatingWidgetMode: document.getElementById('floatingWidgetMode'),
        confidenceMode: document.getElementById('confidenceMode'),
        autoSubmit: document.getElementById('autoSubmit'),
        exportBtn: document.getElementById('exportBtn'),
        panicBtn: document.getElementById('panicBtn'),
        logsContainer: document.getElementById('logsContainer'),
        clearLogsBtn: document.getElementById('clearLogsBtn'),
        miniTerminal: document.getElementById('miniTerminal'),
        statusText: document.getElementById('statusText'),
        statusInd: document.getElementById('connectionStatus')
    };

    // --- Gestión de Tema ---
    function updateTheme(isLight) {
        if (isLight) {
            document.body.classList.add('light-mode');
            if (elements.themeIcon) elements.themeIcon.textContent = '🌙';
        } else {
            document.body.classList.remove('light-mode');
            if (elements.themeIcon) elements.themeIcon.textContent = '☀️';
        }
    }

    // --- Cargar Configuración Inicial ---
    chrome.storage.local.get(['geminiApiKey', 'backupApiKey', 'lightMode', 'personality', 'floatingWidget', 'confidenceMode', 'autoSubmit'], (res) => {
        if (res.geminiApiKey && elements.apiKeyInput) elements.apiKeyInput.value = res.geminiApiKey;
        if (res.backupApiKey && elements.backupKeyInput) elements.backupKeyInput.value = res.backupApiKey;

        // Toggles
        if (elements.stealthMode) elements.stealthMode.checked = !!res.stealthMode;
        if (elements.tutorMode) elements.tutorMode.checked = !!res.tutorMode;
        if (elements.floatingWidgetMode) elements.floatingWidgetMode.checked = !!res.floatingWidget;
        if (elements.confidenceMode) elements.confidenceMode.checked = !!res.confidenceMode;
        if (elements.autoSubmit) elements.autoSubmit.checked = !!res.autoSubmit;

        if (res.personality && elements.personaSelect) elements.personaSelect.value = res.personality;

        // Tema Init
        updateTheme(!!res.lightMode);
    });

    // --- Listeners de Configuración ---

    // Generic Toggles
    const toggles = ['confidenceMode', 'autoSubmit', 'stealthMode', 'tutorMode'];
    toggles.forEach(id => {
        if (elements[id]) {
            elements[id].addEventListener('change', (e) => {
                const val = e.target.checked;
                chrome.storage.local.set({ [id]: val });
                logToUI('INFO', `${id}: ${val ? 'ON' : 'OFF'}`);
            });
        }
    });

    // Floating Widget Special Logic
    if (elements.floatingWidgetMode) {
        elements.floatingWidgetMode.addEventListener('change', async (e) => {
            const enabled = e.target.checked;
            chrome.storage.local.set({ floatingWidget: enabled });

            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab) {
                chrome.tabs.sendMessage(tab.id, { action: "toggle_widget" });
            }
            logToUI('INFO', `Widget Flotante: ${enabled ? 'ON' : 'OFF'}`);
        });
    }

    // Personality
    if (elements.personaSelect) {
        elements.personaSelect.addEventListener('change', (e) => {
            chrome.storage.local.set({ personality: e.target.value });
            logToUI('INFO', `Personalidad: ${e.target.value}`);
        });
    }

    // Theme
    if (elements.themeToggle) {
        elements.themeToggle.addEventListener('click', () => {
            const isLight = !document.body.classList.contains('light-mode');
            updateTheme(isLight);
            chrome.storage.local.set({ lightMode: isLight });
        });
    }

    // Guardar Keys
    if (elements.saveKeyBtn) {
        elements.saveKeyBtn.addEventListener('click', () => {
            const key = elements.apiKeyInput ? elements.apiKeyInput.value.trim() : '';
            const backup = elements.backupKeyInput ? elements.backupKeyInput.value.trim() : '';

            chrome.storage.local.set({
                geminiApiKey: key,
                backupApiKey: backup
            }, () => {
                logToUI('SUCCESS', 'Configuración guardada');
                animateStatus('ready', 'G.S Ready');
            });
        });
    }

    // --- Panel Settings Navegación ---
    if (elements.settingsBtn) {
        elements.settingsBtn.addEventListener('click', () => {
            if (elements.settingsTab) elements.settingsTab.classList.remove('hidden');
            loadLogs();
        });
    }

    if (elements.closeSettings) {
        elements.closeSettings.addEventListener('click', () => {
            if (elements.settingsTab) elements.settingsTab.classList.add('hidden');
        });
    }

    // --- Botones Acción Principal ---

    async function runSolverAction(targetPlatform) {
        const key = elements.apiKeyInput ? elements.apiKeyInput.value.trim() : '';
        const backup = elements.backupKeyInput ? elements.backupKeyInput.value.trim() : '';

        if (!key) {
            logToUI('ERROR', 'Falta API Key (Config)');
            if (elements.settingsTab) elements.settingsTab.classList.remove('hidden');
            return;
        }

        animateStatus('busy', `AI Analizando...`);
        logToUI('INFO', `Iniciando: ${targetPlatform}`);

        try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

            chrome.tabs.sendMessage(tab.id, {
                action: "start_sovler",
                config: {
                    apiKey: key,
                    backupKey: backup,
                    personality: elements.personaSelect ? elements.personaSelect.value : 'expert',
                    confidenceMode: elements.confidenceMode ? elements.confidenceMode.checked : false,
                    autoSubmit: elements.autoSubmit ? elements.autoSubmit.checked : false,
                    stealth: elements.stealthMode ? elements.stealthMode.checked : false,
                    tutor: elements.tutorMode ? elements.tutorMode.checked : false,
                    // Legacy properties defaults
                    customPrompt: '',
                    customPrompt: '',
                    zenMode: false,
                    voiceMode: false
                }
            }, (response) => {
                if (chrome.runtime.lastError) {
                    logToUI('ERROR', 'Error conexión. Recarga la página.');
                    animateStatus('error', 'Error Conexión');
                } else {
                    logToUI('INFO', 'Comando enviado OK');
                }
            });

        } catch (err) {
            logToUI('ERROR', err.message);
            animateStatus('error', 'Error');
        }
    }

    if (elements.solveBtn) {
        elements.solveBtn.addEventListener('click', () => runSolverAction('google'));
    }

    if (elements.solveBtnQuizizz) {
        elements.solveBtnQuizizz.addEventListener('click', () => runSolverAction('quizizz'));
    }

    // --- Botones Extra ---
    if (elements.exportBtn) {
        elements.exportBtn.addEventListener('click', async () => {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            chrome.tabs.sendMessage(tab.id, { action: "export_cheat_sheet" });
            logToUI('INFO', 'Exportando...');
        });
    }

    if (elements.panicBtn) {
        elements.panicBtn.addEventListener('click', async () => {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            chrome.tabs.sendMessage(tab.id, { action: "trigger_panic" });
            logToUI('WARN', 'PANIC MODE');
        });
    }


    // --- Logs Utilities ---
    function loadLogs() {
        chrome.storage.local.get(['logs'], (res) => {
            const logs = res.logs || [];
            if (elements.logsContainer) {
                elements.logsContainer.innerHTML = logs.slice().reverse().map(l => `
                    <div class="log-entry">
                        <span class="log-time">[${l.timestamp.split('T')[1].split('.')[0]}]</span>
                        <span class="log-type-${l.type}">${l.type}</span>
                        ${l.message}
                    </div>
                `).join('');
            }
        });
    }

    function logToUI(type, msg) {
        if (elements.miniTerminal) elements.miniTerminal.textContent = `> [${type}] ${msg}`;
        chrome.runtime.sendMessage({ action: "log_event", type, message: msg });
        // Don't auto-reload full logs to save perf, only mini terminal updates
    }

    function animateStatus(type, text) {
        if (elements.statusInd) elements.statusInd.className = `status-indicator ${type}`;
        if (elements.statusText) elements.statusText.textContent = text;
    }

    if (elements.clearLogsBtn) {
        elements.clearLogsBtn.addEventListener('click', () => {
            chrome.storage.local.set({ logs: [] }, loadLogs);
        });
    }

    // Real-time listener
    chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace === 'local' && changes.logs) {
            const newLogs = changes.logs.newValue;
            if (newLogs && newLogs.length > 0) {
                const lastLog = newLogs[newLogs.length - 1];
                if (elements.miniTerminal) {
                    elements.miniTerminal.textContent = `> ${lastLog.message}`;
                    if (lastLog.type === 'ERROR') elements.miniTerminal.style.color = '#ef4444';
                    else if (lastLog.type === 'SUCCESS') elements.miniTerminal.style.color = '#10b981';
                    else elements.miniTerminal.style.color = 'var(--secondary-color)';
                }
                if (!elements.settingsTab.classList.contains('hidden')) loadLogs();
            }
        }
    });
});
