const DB_NAME = "g-oclock-db";
const DB_VERSION = 1;
const STORE_NAME = "takes";
const CHART_FUTURE_HOURS = 2;
const MAX_VISIBLE_HISTORY = 200;
const DEFAULT_DOSE_ML = 1.0;
const MIN_DOSE_ML = 0.1;
const MAX_DOSE_ML = 5.0;
const DOSE_STEP_CENTS = 10;
const DOSE_QUARTER_CENTS = 25;
const MIN_DOSE_CENTS = Math.round(MIN_DOSE_ML * 100);
const MAX_DOSE_CENTS = Math.round(MAX_DOSE_ML * 100);
const DEFAULT_MAX_ALLOWED_LEVEL = 100;
const REFERENCE_HOURLY_DOSE_ML = 1.0;
const MAX_RECOMMENDED_DOSE_MULTIPLIER = 1.5;
const MAX_ALLOWED_STEP = 10;
const MIN_MAX_ALLOWED_LEVEL = 50;
const MAX_MAX_ALLOWED_LEVEL = 500;
const MAX_ALLOWED_STORAGE_KEY = "g-oclock-max-allowed-level-v4";
const LEVEL_EXPLANATION_STORAGE_KEY = "g-oclock-level-explanation-v1";
const RECOMMENDATION_HORIZON_HOURS = 8;
const LEVEL_EPSILON = 0.000001;
const DOSE_INTERVAL_MINUTES = 60;
const ELIMINATION_RATE = Math.log(2) / 40;
const ABSORPTION_RATE = 0.0769716504832833;

const REFERENCE_DOSE_COUNT = 3;

function steadyStateHourlyPeak() {
    let eliminationAccumulation = 0;
    let absorptionAccumulation = 0;
    for (let dose = 0; dose < REFERENCE_DOSE_COUNT; dose += 1) {
        eliminationAccumulation += Math.exp(-ELIMINATION_RATE * DOSE_INTERVAL_MINUTES * dose);
        absorptionAccumulation += Math.exp(-ABSORPTION_RATE * DOSE_INTERVAL_MINUTES * dose);
    }
    const peakMinutes = Math.log(
        (ABSORPTION_RATE * absorptionAccumulation) /
        (ELIMINATION_RATE * eliminationAccumulation)
    ) / (ABSORPTION_RATE - ELIMINATION_RATE);

    return (
        eliminationAccumulation * Math.exp(-ELIMINATION_RATE * peakMinutes) -
        absorptionAccumulation * Math.exp(-ABSORPTION_RATE * peakMinutes)
    );
}

const HOURLY_STEADY_STATE_PEAK = steadyStateHourlyPeak();

const elements = {
    appShell: document.getElementById("appShell"),
    installScreen: document.getElementById("installScreen"),
    installButton: document.getElementById("installButton"),
    installSteps: document.getElementById("installSteps"),
    shareButton: document.getElementById("shareButton"),
    shareButtonText: document.getElementById("shareButtonText"),
    lastTakenText: document.getElementById("lastTakenText"),
    lastTakenDetail: document.getElementById("lastTakenDetail"),
    takeButton: document.getElementById("takeButton"),
    doseDownButton: document.getElementById("doseDownButton"),
    doseUpButton: document.getElementById("doseUpButton"),
    maxAllowedDownButton: document.getElementById("maxAllowedDownButton"),
    maxAllowedUpButton: document.getElementById("maxAllowedUpButton"),
    maxAllowedText: document.getElementById("maxAllowedText"),
    maxRecommendedText: document.getElementById("maxRecommendedText"),
    maxRecommendedDetail: document.getElementById("maxRecommendedDetail"),
    totalTakesText: document.getElementById("totalTakesText"),
    totalDoseText: document.getElementById("totalDoseText"),
    levelValue: document.getElementById("levelValue"),
    levelBarFill: document.getElementById("levelBarFill"),
    peakText: document.getElementById("peakText"),
    levelExplanationButton: document.getElementById("levelExplanationButton"),
    levelExplanationDialog: document.getElementById("levelExplanationDialog"),
    chart: document.getElementById("levelChart"),
    historyList: document.getElementById("historyList"),
    historySummary: document.getElementById("historySummary"),
    resetButton: document.getElementById("resetButton"),
    resetDialog: document.getElementById("resetDialog"),
    editTimeDialog: document.getElementById("editTimeDialog"),
    editTimeInput: document.getElementById("editTimeInput"),
    updateBanner: document.getElementById("updateBanner"),
    updateButton: document.getElementById("updateButton"),
    takeCelebration: document.getElementById("takeCelebration"),
    takeParticles: document.getElementById("takeParticles"),
    takeStampDose: document.getElementById("takeStampDose"),
    takeStampTime: document.getElementById("takeStampTime")
};

let takes = [];
let dbPromise;
let selectedDoseMl = DEFAULT_DOSE_ML;
let maxAllowedLevel = loadMaxAllowedLevel();
let pendingServiceWorker = null;
let updateReloadRequested = false;
let updateReloadTimer = null;
let deferredInstallPrompt = null;
let celebrationTimer = null;
let shareFeedbackTimer = null;
let editingTakeId = null;

window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    deferredInstallPrompt = event;
    renderInstallScreen();
});

function isStandalonePWA() {
    return (
        window.matchMedia("(display-mode: standalone)").matches ||
        window.matchMedia("(display-mode: fullscreen)").matches ||
        window.navigator.standalone === true
    );
}

function isIOS() {
    return (
        /iphone|ipad|ipod/i.test(navigator.userAgent) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
    );
}

function isAndroid() {
    return /android/i.test(navigator.userAgent);
}

function shouldRequireInstallation() {
    return (isIOS() || isAndroid()) && !isStandalonePWA();
}

function setInstallSteps(steps) {
    elements.installSteps.textContent = "";
    steps.forEach(step => {
        const item = document.createElement("li");
        item.textContent = step;
        elements.installSteps.append(item);
    });
}

function renderInstallScreen() {
    const android = isAndroid();
    const ios = isIOS();

    elements.installButton.hidden = !(android && deferredInstallPrompt);

    if (android && deferredInstallPrompt) {
        setInstallSteps([
            "Tap Install app.",
            "Confirm the browser prompt.",
            "Open G O'Clock from your Home Screen."
        ]);
        return;
    }

    if (android) {
        setInstallSteps([
            "Tap the browser menu.",
            "Tap Install app or Add to Home screen.",
            "Open G O'Clock from your Home Screen."
        ]);
        return;
    }

    if (ios) {
        setInstallSteps([
            "Tap the Share button.",
            "Choose Add to Home Screen.",
            "Open G O'Clock from the new icon."
        ]);
        return;
    }

    setInstallSteps([
        "Open your browser menu.",
        "Choose Install app or Add to Home screen.",
        "Open G O'Clock from the installed icon."
    ]);
}

async function handleInstallClick() {
    if (!deferredInstallPrompt) return;

    elements.installButton.disabled = true;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    elements.installButton.disabled = false;
    renderInstallScreen();
}

function reloadWithCacheBust() {
    const url = new URL(window.location.href);
    url.searchParams.set("app-refresh", String(Date.now()));
    window.location.replace(url.toString());
}

function shareUrl() {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    return url.toString();
}

function showShareFeedback(message) {
    window.clearTimeout(shareFeedbackTimer);
    elements.shareButtonText.textContent = message;
    shareFeedbackTimer = window.setTimeout(() => {
        elements.shareButtonText.textContent = "Share";
    }, 1800);
}

async function copyShareUrl(url) {
    if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        return;
    }

    const input = document.createElement("textarea");
    input.value = url;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.append(input);
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
    if (!copied) throw new Error("Copy failed");
}

async function handleShare() {
    const url = shareUrl();

    if (navigator.share) {
        try {
            await navigator.share({
                title: "G O'Clock",
                text: "Try G O'Clock.",
                url
            });
            return;
        } catch (error) {
            if (error.name === "AbortError") return;
        }
    }

    try {
        await copyShareUrl(url);
        showShareFeedback("Link copied");
    } catch (error) {
        console.error(error);
        showShareFeedback("Could not copy");
    }
}

function loadMaxAllowedLevel() {
    const saved = localStorage.getItem(MAX_ALLOWED_STORAGE_KEY);
    if (saved === null) return DEFAULT_MAX_ALLOWED_LEVEL;

    const savedLevel = Number(saved);
    return normalizeMaxAllowedLevel(Number.isFinite(savedLevel) ? savedLevel : DEFAULT_MAX_ALLOWED_LEVEL);
}

function normalizeDose(doseMl) {
    const cents = Math.round(doseMl * 100);
    return centsToMl(nearestAllowedDoseCents(cents));
}

function centsToMl(cents) {
    return Number((cents / 100).toFixed(2));
}

function isAllowedDoseCents(cents) {
    return cents % DOSE_STEP_CENTS === 0 || cents % DOSE_QUARTER_CENTS === 0;
}

function nearestAllowedDoseCents(cents) {
    const clamped = Math.min(MAX_DOSE_CENTS, Math.max(MIN_DOSE_CENTS, cents));

    for (let offset = 0; offset <= DOSE_QUARTER_CENTS; offset += 1) {
        const down = clamped - offset;
        if (down >= MIN_DOSE_CENTS && isAllowedDoseCents(down)) return down;

        const up = clamped + offset;
        if (up <= MAX_DOSE_CENTS && isAllowedDoseCents(up)) return up;
    }

    return clamped;
}

function adjacentDose(doseMl, direction) {
    const current = Math.round(normalizeDose(doseMl) * 100);
    for (
        let cents = current + direction;
        cents >= MIN_DOSE_CENTS && cents <= MAX_DOSE_CENTS;
        cents += direction
    ) {
        if (isAllowedDoseCents(cents)) return centsToMl(cents);
    }

    return centsToMl(current);
}

function previousDose(doseMl) {
    return adjacentDose(doseMl, -1);
}

function nextDose(doseMl) {
    return adjacentDose(doseMl, 1);
}

function floorAllowedDose(doseMl) {
    const clamped = Math.min(MAX_DOSE_CENTS, Math.max(0, Math.floor(doseMl * 100)));

    for (let cents = clamped; cents >= 0; cents -= 1) {
        if (cents === 0 || isAllowedDoseCents(cents)) return centsToMl(cents);
    }

    return 0;
}

function normalizeMaxAllowedLevel(level) {
    const stepped = Math.round(level / MAX_ALLOWED_STEP) * MAX_ALLOWED_STEP;
    return Math.min(MAX_MAX_ALLOWED_LEVEL, Math.max(MIN_MAX_ALLOWED_LEVEL, stepped));
}

function recommendationDoseCapMl() {
    return Math.min(
        MAX_DOSE_ML,
        REFERENCE_HOURLY_DOSE_ML * (maxAllowedLevel / 100) * MAX_RECOMMENDED_DOSE_MULTIPLIER
    );
}

function formatMl(doseMl) {
    const rounded = Math.round(Math.max(0, doseMl) * 100) / 100;
    return `${Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/0$/, "")} ml`;
}

function formatDose(doseMl) {
    return formatMl(normalizeDose(doseMl));
}

function takeDose(take) {
    return normalizeDose(Number.isFinite(take.doseMl) ? take.doseMl : DEFAULT_DOSE_ML);
}

function setSelectedDose(doseMl) {
    selectedDoseMl = normalizeDose(doseMl);
    render();
}

function setMaxAllowedLevel(level) {
    maxAllowedLevel = normalizeMaxAllowedLevel(level);
    localStorage.setItem(MAX_ALLOWED_STORAGE_KEY, String(maxAllowedLevel));
    render();
}

function openLevelExplanation() {
    if (!elements.levelExplanationDialog.open) {
        elements.levelExplanationDialog.showModal();
    }
}

function renderDoseControls() {
    const dose = formatDose(selectedDoseMl);
    elements.takeButton.textContent = `Take ${dose} G`;
    elements.doseDownButton.disabled = selectedDoseMl <= MIN_DOSE_ML;
    elements.doseUpButton.disabled = selectedDoseMl >= MAX_DOSE_ML;
    elements.maxAllowedText.textContent = `${maxAllowedLevel}%`;
    elements.maxAllowedDownButton.disabled = maxAllowedLevel <= MIN_MAX_ALLOWED_LEVEL;
    elements.maxAllowedUpButton.disabled = maxAllowedLevel >= MAX_MAX_ALLOWED_LEVEL;
}

function openDatabase() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
                store.createIndex("takenAt", "takenAt");
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

    return dbPromise;
}

async function readTakes() {
    const db = await openDatabase();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readonly");
        const store = transaction.objectStore(STORE_NAME);
        const request = store.getAll();

        request.onsuccess = () => {
            resolve(request.result.sort((a, b) => b.takenAt - a.takenAt));
        };
        request.onerror = () => reject(request.error);
    });
}

async function writeTake(take) {
    const db = await openDatabase();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).put(take);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}

async function deleteTake(id) {
    const db = await openDatabase();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).delete(id);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}

async function updateTakeTime(id, takenAt) {
    const take = takes.find(item => item.id === id);
    if (!take) return;
    await writeTake({ ...take, takenAt });
}

async function clearTakes() {
    const db = await openDatabase();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).clear();
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}

function relativeLevel(minutes) {
    if (minutes <= 0) return 0;

    const concentration =
        Math.exp(-ELIMINATION_RATE * minutes) -
        Math.exp(-ABSORPTION_RATE * minutes);

    return 100 * concentration / HOURLY_STEADY_STATE_PEAK;
}

function combinedLevelAt(timestamp) {
    return takes.reduce((sum, take) => {
        const minutes = (timestamp - take.takenAt) / 60000;
        return minutes >= 0 ? sum + relativeLevel(minutes) * takeDose(take) : sum;
    }, 0);
}

function projectedMaxLevelWithDose(now, doseMl) {
    const endTime = now + RECOMMENDATION_HORIZON_HOURS * 60 * 60 * 1000;
    const sampleEveryMs = 60 * 1000;
    let maxLevel = 0;

    for (let timestamp = now; timestamp <= endTime; timestamp += sampleEveryMs) {
        const minutesAfterNewTake = (timestamp - now) / 60000;
        const projectedLevel = combinedLevelAt(timestamp) + relativeLevel(minutesAfterNewTake) * doseMl;
        maxLevel = Math.max(maxLevel, projectedLevel);
    }

    return maxLevel;
}

function staysUnderMaxLevel(level) {
    return level <= maxAllowedLevel + LEVEL_EPSILON;
}

function maxRecommendedDose(now) {
    if (projectedMaxLevelWithDose(now, 0) > maxAllowedLevel) {
        return 0;
    }

    const recommendationCapCents = Math.floor(recommendationDoseCapMl() * 100);
    for (let cents = recommendationCapCents; cents >= 0; cents -= 1) {
        if (!isAllowedDoseCents(cents)) continue;

        const doseMl = centsToMl(cents);
        if (staysUnderMaxLevel(projectedMaxLevelWithDose(now, doseMl))) {
            return doseMl;
        }
    }

    return 0;
}

function formatTime(timestamp) {
    return new Intl.DateTimeFormat(undefined, {
        hour: "2-digit",
        minute: "2-digit"
    }).format(new Date(timestamp));
}

function startOfDay(timestamp) {
    const date = new Date(timestamp);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
}

function formatHistoryTime(timestamp, now = Date.now()) {
    const time = formatTime(timestamp);
    const dayDiff = Math.round((startOfDay(now) - startOfDay(timestamp)) / 86400000);

    if (dayDiff === 0) return time;
    if (dayDiff === 1) return `Yesterday, ${time}`;

    const date = new Intl.DateTimeFormat(undefined, {
        day: "numeric",
        month: "short"
    }).format(new Date(timestamp));
    return `${date}, ${time}`;
}

function formatDuration(ms) {
    const totalMinutes = Math.max(0, Math.round(ms / 60000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    if (hours === 0) return `${minutes}m`;
    if (minutes === 0) return `${hours}h`;
    return `${hours}h ${minutes}m`;
}

function formatDateTimeInput(timestamp) {
    const date = new Date(timestamp);
    const offsetMs = date.getTimezoneOffset() * 60000;
    return new Date(timestamp - offsetMs).toISOString().slice(0, 16);
}

function openTimeEditor(take) {
    editingTakeId = take.id;
    elements.editTimeInput.value = formatDateTimeInput(take.takenAt);
    elements.editTimeDialog.showModal();
}

function renderHistory() {
    elements.historyList.textContent = "";

    if (takes.length === 0) {
        const empty = document.createElement("li");
        empty.className = "empty-state";
        empty.textContent = "No takes recorded yet.";
        elements.historyList.append(empty);
        elements.historySummary.textContent = "Stored on this device for offline use.";
        return;
    }

    const totalDose = takes.reduce((sum, take) => sum + takeDose(take), 0);
    elements.historySummary.textContent = `${takes.length} take${takes.length === 1 ? "" : "s"}, ${formatDose(totalDose)} stored. Swipe left to edit or delete.`;

    takes.slice(0, MAX_VISIBLE_HISTORY).forEach(take => {
        const item = document.createElement("li");
        const content = document.createElement("div");
        const label = document.createElement("time");
        const detail = document.createElement("span");
        const actions = document.createElement("div");
        const editButton = document.createElement("button");
        const deleteButton = document.createElement("button");

        label.dateTime = new Date(take.takenAt).toISOString();
        label.textContent = formatHistoryTime(take.takenAt);
        detail.textContent = `${formatDose(takeDose(take))} - ${formatDuration(Date.now() - take.takenAt)} ago`;
        content.className = "history-item-content";
        content.tabIndex = 0;
        content.setAttribute("role", "group");
        content.setAttribute("aria-label", `${label.textContent}, ${detail.textContent}. Swipe left to reveal edit and delete.`);
        actions.className = "history-actions";
        editButton.className = "history-edit";
        editButton.type = "button";
        editButton.textContent = "Edit";
        editButton.setAttribute("aria-label", `Edit take from ${label.textContent}`);
        deleteButton.className = "history-delete";
        deleteButton.type = "button";
        deleteButton.textContent = "Delete";
        deleteButton.setAttribute("aria-label", `Delete take from ${label.textContent}`);

        let startX = 0;
        let startY = 0;
        let pointerId = null;
        let dragging = false;
        let verticalScroll = false;
        let suppressClick = false;
        let actionsWereVisible = false;

        content.addEventListener("pointerdown", event => {
            if (event.pointerType === "mouse" && event.button !== 0) return;
            startX = event.clientX;
            startY = event.clientY;
            pointerId = event.pointerId;
            dragging = false;
            verticalScroll = false;
            actionsWereVisible = item.classList.contains("is-actions-visible");
        });

        content.addEventListener("pointermove", event => {
            if (event.pointerId !== pointerId) return;
            const deltaX = event.clientX - startX;
            const deltaY = event.clientY - startY;
            const horizontalDistance = Math.abs(deltaX);
            const verticalDistance = Math.abs(deltaY);

            if (!dragging && !verticalScroll && verticalDistance > 8 && verticalDistance > horizontalDistance) {
                verticalScroll = true;
            }
            if (verticalScroll) return;

            if (
                !dragging &&
                horizontalDistance > 14 &&
                (actionsWereVisible || deltaX < 0) &&
                horizontalDistance > verticalDistance * 1.5
            ) {
                dragging = true;
                content.setPointerCapture(pointerId);
            }
            if (!dragging) return;

            suppressClick = true;
            const startingOffset = actionsWereVisible ? -168 : 0;
            const offset = Math.max(-168, Math.min(0, startingOffset + deltaX));
            content.style.transform = `translateX(${offset}px)`;
        });

        const finishSwipe = event => {
            if (event.pointerId !== pointerId) return;
            const deltaX = event.clientX - startX;
            if (dragging) {
                const startingOffset = actionsWereVisible ? -168 : 0;
                item.classList.toggle("is-actions-visible", startingOffset + deltaX < -84);
            }
            content.style.transform = "";
            if (content.hasPointerCapture(pointerId)) content.releasePointerCapture(pointerId);
            pointerId = null;
            dragging = false;
            verticalScroll = false;
        };

        content.addEventListener("pointerup", finishSwipe);
        content.addEventListener("pointercancel", finishSwipe);
        content.addEventListener("click", () => {
            suppressClick = false;
        });
        content.addEventListener("keydown", event => {
            if (event.key === "ArrowLeft") item.classList.add("is-actions-visible");
            if (event.key === "ArrowRight" || event.key === "Escape") item.classList.remove("is-actions-visible");
        });
        editButton.addEventListener("click", () => openTimeEditor(take));
        deleteButton.addEventListener("click", async () => {
            deleteButton.disabled = true;
            await deleteTake(take.id);
            takes = await readTakes();
            render();
        });

        content.append(label, detail);
        actions.append(editButton, deleteButton);
        item.append(actions, content);
        elements.historyList.append(item);
    });
}

function drawChart(now) {
    const canvas = elements.chart;
    const context = canvas.getContext("2d");
    const width = canvas.width;
    const height = canvas.height;
    const pad = 34;
    const plotWidth = width - pad * 2;
    const plotHeight = height - pad * 2;
    const futureMs = CHART_FUTURE_HOURS * 60 * 60 * 1000;
    const firstTake = takes.length > 0 ? takes[takes.length - 1].takenAt : now;
    const startTime = Math.min(firstTake, now);
    const endTime = now + futureMs;
    const duration = Math.max(1, endTime - startTime);
    const samples = Math.max(96, Math.min(240, Math.ceil(duration / 120000)));
    const points = [];

    for (let index = 0; index <= samples; index += 1) {
        const timestamp = startTime + (index / samples) * duration;
        points.push(combinedLevelAt(timestamp));
    }

    const maxLevel = Math.max(100, maxAllowedLevel, ...points);
    const currentLevel = combinedLevelAt(now);
    const nowX = pad + ((now - startTime) / duration) * plotWidth;
    const nowY = pad + plotHeight - (Math.min(currentLevel, maxLevel) / maxLevel) * plotHeight;
    const allowedMaxY = pad + plotHeight - (maxAllowedLevel / maxLevel) * plotHeight;

    context.clearRect(0, 0, width, height);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);

    context.strokeStyle = "#dfe4ea";
    context.lineWidth = 1;
    context.beginPath();
    for (let i = 0; i <= 4; i += 1) {
        const y = pad + (plotHeight / 4) * i;
        context.moveTo(pad, y);
        context.lineTo(width - pad, y);
    }
    context.stroke();

    context.strokeStyle = "#c84630";
    context.lineWidth = 2;
    context.setLineDash([8, 8]);
    context.beginPath();
    context.moveTo(pad, allowedMaxY);
    context.lineTo(width - pad, allowedMaxY);
    context.stroke();
    context.setLineDash([]);

    context.strokeStyle = "#1f8a70";
    context.lineWidth = 5;
    context.lineJoin = "round";
    context.lineCap = "round";
    context.beginPath();

    points.forEach((level, index) => {
        const x = pad + (index / samples) * plotWidth;
        const y = pad + plotHeight - (Math.min(level, maxLevel) / maxLevel) * plotHeight;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
    });
    context.stroke();

    context.strokeStyle = "#14213d";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(nowX, pad);
    context.lineTo(nowX, pad + plotHeight);
    context.stroke();

    context.fillStyle = "#14213d";
    context.beginPath();
    context.arc(nowX, nowY, 7, 0, Math.PI * 2);
    context.fill();

    context.fillStyle = "#ffffff";
    context.beginPath();
    context.arc(nowX, nowY, 3, 0, Math.PI * 2);
    context.fill();

    context.fillStyle = "#647084";
    context.font = "24px system-ui, sans-serif";
    context.fillText(takes.length > 0 ? "first" : "now", pad, height - 8);
    context.textAlign = "center";
    context.fillText("now", nowX, height - 8);
    context.textAlign = "right";
    context.fillText(`+${CHART_FUTURE_HOURS}h`, width - pad, height - 8);
    context.textAlign = "left";
    context.fillText(`${Math.round(maxLevel)}%`, pad, 24);
    context.fillStyle = "#c84630";
    context.fillText("max", pad, Math.max(22, allowedMaxY - 8));
}

function render() {
    const now = Date.now();
    const latest = takes[0];
    const level = combinedLevelAt(now);
    const totalDose = takes.reduce((sum, take) => sum + takeDose(take), 0);
    const recommendedDose = maxRecommendedDose(now);
    const selectedProjectedMax = projectedMaxLevelWithDose(now, selectedDoseMl);
    const barLevel = Math.min(100, Math.max(0, (level / maxAllowedLevel) * 100));

    if (latest) {
        const elapsed = now - latest.takenAt;
        elements.lastTakenText.textContent = `${formatDuration(elapsed)} ago`;
        elements.lastTakenDetail.textContent = `${formatDose(takeDose(latest))} at ${formatTime(latest.takenAt)}`;
    } else {
        elements.lastTakenText.textContent = "No takes yet";
        elements.lastTakenDetail.textContent = "Tap the button when you take G.";
    }

    elements.levelValue.textContent = `${Math.round(level)}%`;
    elements.levelBarFill.style.width = `${barLevel}%`;
    elements.totalTakesText.textContent = String(takes.length);
    elements.totalDoseText.textContent = formatMl(totalDose);
    elements.peakText.textContent = "100% = 1 ml every hour";
    elements.maxRecommendedText.textContent = formatMl(recommendedDose);
    const selectedDoseIsSafe = staysUnderMaxLevel(selectedProjectedMax);
    elements.maxRecommendedDetail.textContent = !selectedDoseIsSafe
        ? `Selected dose may raise your level to ${Math.round(selectedProjectedMax)}%.`
        : `Selected dose stays under your ${maxAllowedLevel}% limit.`;
    elements.takeButton.classList.toggle("safe-dose", selectedDoseIsSafe);
    elements.takeButton.classList.toggle("unsafe-dose", !selectedDoseIsSafe);
    renderDoseControls();

    renderHistory();
    drawChart(now);
}

async function handleTake() {
    if (elements.takeButton.disabled) return;

    const selectedProjectedMax = projectedMaxLevelWithDose(Date.now(), selectedDoseMl);
    const selectedDoseIsSafe = staysUnderMaxLevel(selectedProjectedMax);
    const take = {
        id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
        takenAt: Date.now(),
        doseMl: selectedDoseMl
    };

    elements.takeButton.disabled = true;
    elements.takeButton.classList.add("is-saving");

    try {
        await writeTake(take);
        takes = await readTakes();
        render();
        showTakeCelebration(take, selectedDoseIsSafe);
    } finally {
        elements.takeButton.disabled = false;
        elements.takeButton.classList.remove("is-saving");
    }
}

function showTakeCelebration(take, isSafe) {
    const buttonRect = elements.takeButton.getBoundingClientRect();
    const originX = buttonRect.left + buttonRect.width / 2;
    const originY = buttonRect.top + buttonRect.height / 2;

    elements.takeStampDose.textContent = formatDose(takeDose(take));
    elements.takeStampTime.textContent = formatTime(take.takenAt);
    elements.takeCelebration.classList.toggle("is-warning", !isSafe);
    elements.takeCelebration.style.setProperty("--burst-x", `${originX}px`);
    elements.takeCelebration.style.setProperty("--burst-y", `${originY}px`);
    elements.takeParticles.replaceChildren();

    for (let index = 0; index < 20; index += 1) {
        const particle = document.createElement("i");
        const angle = (360 / 20) * index + (index % 2 ? 7 : -3);
        particle.style.setProperty("--angle", `${angle}deg`);
        particle.style.setProperty("--distance", `${90 + (index % 5) * 26}px`);
        particle.style.setProperty("--delay", `${(index % 4) * 18}ms`);
        particle.style.setProperty("--spin", `${index % 2 ? 210 : -210}deg`);
        elements.takeParticles.append(particle);
    }

    window.clearTimeout(celebrationTimer);
    elements.takeCelebration.classList.remove("is-active");
    void elements.takeCelebration.offsetWidth;
    elements.takeCelebration.classList.add("is-active");
    document.body.classList.add("take-celebrating");

    if (navigator.vibrate) navigator.vibrate([18, 35, 28]);

    celebrationTimer = window.setTimeout(() => {
        elements.takeCelebration.classList.remove("is-active");
        document.body.classList.remove("take-celebrating");
    }, 2200);
}

async function handleReset() {
    await clearTakes();
    takes = [];
    render();
}

function showUpdateBanner(worker) {
    pendingServiceWorker = worker;
    elements.updateBanner.hidden = false;
}

async function setupServiceWorkerUpdates() {
    if (!("serviceWorker" in navigator)) return;

    const registration = await navigator.serviceWorker.register("sw.js");
    registration.update();

    if (registration.waiting) {
        showUpdateBanner(registration.waiting);
    }

    registration.addEventListener("updatefound", () => {
        const newWorker = registration.installing;
        if (!newWorker) return;

        newWorker.addEventListener("statechange", () => {
            if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                showUpdateBanner(newWorker);
            }
        });
    });

    navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!updateReloadRequested) return;
        if (updateReloadTimer) {
            window.clearTimeout(updateReloadTimer);
        }
        reloadWithCacheBust();
    });
}

async function init() {
    setupServiceWorkerUpdates().catch(error => console.error(error));

    if (shouldRequireInstallation()) {
        elements.installScreen.hidden = false;
        elements.appShell.hidden = true;
        elements.installButton.addEventListener("click", handleInstallClick);
        renderInstallScreen();
        return;
    }

    elements.installScreen.hidden = true;
    elements.appShell.hidden = false;
    elements.shareButton.addEventListener("click", handleShare);
    elements.takeButton.addEventListener("click", handleTake);
    elements.doseDownButton.addEventListener("click", () => setSelectedDose(previousDose(selectedDoseMl)));
    elements.doseUpButton.addEventListener("click", () => setSelectedDose(nextDose(selectedDoseMl)));
    elements.maxAllowedDownButton.addEventListener("click", () => setMaxAllowedLevel(maxAllowedLevel - MAX_ALLOWED_STEP));
    elements.maxAllowedUpButton.addEventListener("click", () => setMaxAllowedLevel(maxAllowedLevel + MAX_ALLOWED_STEP));
    elements.levelExplanationButton.addEventListener("click", openLevelExplanation);
    elements.resetButton.addEventListener("click", () => elements.resetDialog.showModal());
    elements.updateButton.addEventListener("click", () => {
        if (!pendingServiceWorker) {
            reloadWithCacheBust();
            return;
        }

        updateReloadRequested = true;
        elements.updateButton.disabled = true;
        elements.updateButton.textContent = "Reloading";
        pendingServiceWorker.postMessage({ type: "SKIP_WAITING" });
        updateReloadTimer = window.setTimeout(reloadWithCacheBust, 800);
    });
    elements.resetDialog.addEventListener("close", () => {
        if (elements.resetDialog.returnValue === "confirm") {
            handleReset();
        }
    });
    elements.editTimeDialog.addEventListener("close", async () => {
        if (elements.editTimeDialog.returnValue !== "confirm" || !editingTakeId) {
            editingTakeId = null;
            return;
        }

        const takenAt = new Date(elements.editTimeInput.value).getTime();
        if (Number.isFinite(takenAt)) {
            await updateTakeTime(editingTakeId, takenAt);
            takes = await readTakes();
            render();
        }
        editingTakeId = null;
    });
    elements.levelExplanationDialog.addEventListener("close", () => {
        localStorage.setItem(LEVEL_EXPLANATION_STORAGE_KEY, "seen");
    });

    takes = await readTakes();
    render();
    if (localStorage.getItem(LEVEL_EXPLANATION_STORAGE_KEY) === null) {
        window.setTimeout(openLevelExplanation, 500);
    }
    setInterval(render, 15000);
}

init().catch(error => {
    console.error(error);
    elements.lastTakenDetail.textContent = "Could not load local storage.";
});
