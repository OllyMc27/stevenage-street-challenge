(() => {
  "use strict";

  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const STORAGE_KEY = "stevenage-street-challenge-v2";
  const GAME_SECONDS = 300;
  const APP_VERSION = "2.0";
  const ROUND_COUNT = 3;
  const STREETS_PER_ROUND = 5;
  const TOTAL_STREETS = ROUND_COUNT * STREETS_PER_ROUND;
  const SLOT_STYLES = [
    { colour: "#006d8f", soft: "#dff3f8" },
    { colour: "#b63d59", soft: "#fbe6eb" },
    { colour: "#7a5200", soft: "#f7edcf" },
    { colour: "#604db0", soft: "#ebe7fa" },
    { colour: "#14724f", soft: "#dff3ea" }
  ];

  let mapData;
  let map;
  let contextReady;
  let highlightGroup;
  let highlightRenderer;
  let markerGroup;
  let state = null;
  let ticker = null;
  let touchDrag = null;

  function getStore() {
    const blank = { games: 0, totalScore: 0, best: 0, daily: {}, streak: 0, bestStreak: 0, lastDaily: null };
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
      return { ...blank, ...(stored && typeof stored === "object" ? stored : {}) };
    } catch {
      return blank;
    }
  }

  function saveStore(store) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)); } catch { /* The game remains playable without persistence. */ }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>'"]/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
  }

  function londonParts(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
    }).formatToParts(date);
    return Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
  }

  function londonDate(date = new Date()) {
    const { year, month, day } = londonParts(date);
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  function addCalendarDays(dateString, amount) {
    const [year, month, day] = dateString.split("-").map(Number);
    const next = new Date(Date.UTC(year, month - 1, day + amount, 12));
    return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
  }

  function londonMidnightUtc(dateString) {
    const [year, month, day] = dateString.split("-").map(Number);
    const targetAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
    let guess = targetAsUtc;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const local = londonParts(new Date(guess));
      const shownAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
      guess = targetAsUtc - (shownAsUtc - guess);
    }
    return guess;
  }

  function formatCountdown(milliseconds) {
    const total = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
  }

  function hashString(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function mulberry32(seed) {
    return () => {
      seed |= 0;
      seed = (seed + 0x6D2B79F5) | 0;
      let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(items, random = Math.random) {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      [copy[index], copy[swap]] = [copy[swap], copy[index]];
    }
    return copy;
  }

  function distanceMeters(a, b) {
    const lat = ((a[1] + b[1]) / 2) * Math.PI / 180;
    const x = (a[0] - b[0]) * Math.cos(lat);
    const y = a[1] - b[1];
    return Math.sqrt(x * x + y * y) * 111320;
  }

  function roadAnchor(road) {
    let best = road.g[0];
    let bestLength = -1;
    for (const line of road.g) {
      const length = line.slice(1).reduce((total, point, index) => total + distanceMeters(line[index], point), 0);
      if (length > bestLength) { best = line; bestLength = length; }
    }
    return best?.[Math.floor(best.length / 2)] ?? road.p;
  }

  function createRounds(difficulty, seed) {
    const random = mulberry32(seed);
    const pools = {
      easy: shuffle(mapData.roads.filter(road => road.d === "easy"), random),
      medium: shuffle(mapData.roads.filter(road => road.d === "medium"), random),
      hard: shuffle(mapData.roads.filter(road => road.d === "hard"), random)
    };
    const requested = difficulty === "mixed"
      ? shuffle(Array.from({ length: TOTAL_STREETS }, (_, index) => ["easy", "medium", "hard"][index % 3]), random)
      : Array(TOTAL_STREETS).fill(difficulty);
    const used = new Set();
    const rounds = [];

    for (let roundIndex = 0; roundIndex < ROUND_COUNT; roundIndex += 1) {
      const round = [];
      for (const level of requested.slice(roundIndex * STREETS_PER_ROUND, (roundIndex + 1) * STREETS_PER_ROUND)) {
        let selected = pools[level].find(road => !used.has(road.n) && round.every(other => distanceMeters(roadAnchor(road), roadAnchor(other)) >= 800));
        selected ||= pools[level].find(road => !used.has(road.n) && round.every(other => distanceMeters(roadAnchor(road), roadAnchor(other)) >= 500));
        selected ||= pools[level].find(road => !used.has(road.n));
        selected ||= mapData.roads.find(road => !used.has(road.n));
        if (!selected) throw new Error("There are not enough distinct streets to create a game.");
        used.add(selected.n);
        round.push(selected);
      }
      rounds.push(shuffle(round, random));
    }
    return rounds;
  }

  function coordinateLine(line) {
    return line.map(([longitude, latitude]) => [latitude, longitude]);
  }

  function styleForRoad(type) {
    if (["motorway", "trunk"].includes(type)) return { color: "#e9c77e", weight: 7, opacity: .95 };
    if (["primary", "secondary"].includes(type)) return { color: "#f1dba8", weight: 6, opacity: .98 };
    if (type === "tertiary") return { color: "#fffdf8", weight: 4.6, opacity: 1 };
    return { color: "#ffffff", weight: type === "service" ? 2.1 : 3.2, opacity: .98 };
  }

  async function addInBatches(items, callback, size = 500) {
    for (let index = 0; index < items.length; index += size) {
      for (const item of items.slice(index, index + size)) callback(item);
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  }

  async function drawContext() {
    const canvas = L.canvas({ padding: .45, tolerance: 4 });
    const landscape = L.layerGroup().addTo(map);
    const buildings = L.layerGroup().addTo(map);
    const roads = L.layerGroup().addTo(map);

    await addInBatches(mapData.places, feature => {
      const points = coordinateLine(feature.c);
      if (feature.t === "rail") {
        L.polyline(points, { renderer: canvas, color: "#a6adb0", weight: 2.2, opacity: .8, dashArray: "5 4", interactive: false }).addTo(landscape);
      } else if (feature.t === "water-line") {
        L.polyline(points, { renderer: canvas, color: "#9dcfe3", weight: 3, opacity: .85, interactive: false }).addTo(landscape);
      } else {
        const colours = {
          water: ["#b8dce8", "#9dcfe3"], wood: ["#c7dfc5", "#b4d1b2"],
          pitch: ["#d5e7c8", "#b8d7a8"], green: ["#dcebd6", "#cfe1c8"]
        }[feature.t] || ["#dcebd6", "#cfe1c8"];
        L.polygon(points, { renderer: canvas, fillColor: colours[0], fillOpacity: .82, color: colours[1], weight: 1, interactive: false }).addTo(landscape);
      }
    }, 350);

    await addInBatches(mapData.buildings, polygon => {
      L.polygon(coordinateLine(polygon), {
        renderer: canvas, fillColor: "#d7dedf", fillOpacity: .72, color: "#cbd4d5", weight: .65, interactive: false
      }).addTo(buildings);
    }, 650);

    const hiddenTypes = new Set(["footway", "path", "steps", "cycleway", "bridleway", "construction", "proposed", "corridor"]);
    await addInBatches(mapData.contextRoads.filter(road => !hiddenTypes.has(road.t)), road => {
      L.polyline(coordinateLine(road.c), { renderer: canvas, ...styleForRoad(road.t), lineCap: "round", lineJoin: "round", interactive: false }).addTo(roads);
    }, 700);
  }

  function initialiseMap() {
    map = L.map("map", {
      attributionControl: false, zoomControl: true, preferCanvas: true,
      minZoom: 11, maxZoom: 18, zoomSnap: .25, zoomDelta: .5
    }).setView([51.9035, -0.1965], 13);
    L.control.attribution({ prefix: false, position: "bottomright" })
      .addAttribution('Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap contributors</a> · ODbL')
      .addTo(map);
    highlightGroup = L.layerGroup().addTo(map);
    highlightRenderer = L.svg({ padding: .5 });
    markerGroup = L.layerGroup().addTo(map);
    contextReady = drawContext();
  }

  function longestLinePoint(road) {
    const [longitude, latitude] = roadAnchor(road);
    return [latitude, longitude];
  }

  function spreadOverlappingMarkers(compact) {
    const originalPoints = state.markers.map(marker => map.latLngToContainerPoint(marker.getLatLng()));
    const markerOffsets = [[0, -30], [27, -18], [28, 18], [0, 30], [-28, 18]];
    const points = originalPoints.map((point, slot) => L.point(point.x + markerOffsets[slot][0], point.y + markerOffsets[slot][1]));
    const minimumDistance = compact ? 68 : 60;
    const margin = compact ? 38 : 42;
    const size = map.getSize();

    for (let pass = 0; pass < 10; pass += 1) {
      for (let first = 0; first < points.length; first += 1) {
        for (let second = first + 1; second < points.length; second += 1) {
          let dx = points[second].x - points[first].x;
          let dy = points[second].y - points[first].y;
          let distance = Math.hypot(dx, dy);
          if (distance >= minimumDistance) continue;
          if (distance < .01) {
            const angle = (first * 2.3 + second * 1.7) * Math.PI / 3;
            dx = Math.cos(angle);
            dy = Math.sin(angle);
            distance = 1;
          }
          const shift = (minimumDistance - distance) / 2;
          points[first].x -= dx / distance * shift;
          points[first].y -= dy / distance * shift;
          points[second].x += dx / distance * shift;
          points[second].y += dy / distance * shift;
        }
      }
      points.forEach(point => {
        point.x = Math.max(margin, Math.min(size.x - margin, point.x));
        point.y = Math.max(margin, Math.min(size.y - margin, point.y));
      });
    }

    points.forEach((point, slot) => {
      if (point.distanceTo(originalPoints[slot]) < 2) return;
      const original = state.markers[slot].getLatLng();
      const adjusted = map.containerPointToLatLng(point);
      L.polyline([original, adjusted], {
        renderer: highlightRenderer, className: "road-connector road-connector-casing", color: "#fff", weight: 7, opacity: .94, interactive: false
      }).addTo(highlightGroup);
      L.polyline([original, adjusted], {
        renderer: highlightRenderer, className: "road-connector road-connector-colour", color: SLOT_STYLES[slot].colour, weight: 3, opacity: .9, dashArray: "4 5", interactive: false
      }).addTo(highlightGroup);
      state.markers[slot].setLatLng(adjusted);
    });
  }

  function markerStyle(slot) {
    const style = SLOT_STYLES[slot];
    return `--slot-colour:${style.colour};--slot-soft:${style.soft}`;
  }

  function renderMapKey() {
    $("#map-key").innerHTML = `<span class="map-key-label">Road numbers</span>${SLOT_STYLES.map((style, slot) =>
      `<span class="map-key-number" style="${markerStyle(slot)}">${slot + 1}</span>`).join("")}`;
  }

  function drawRound() {
    highlightGroup.clearLayers();
    markerGroup.clearLayers();
    state.layers = [];
    state.markers = [];
    const roads = state.rounds[state.roundIndex];
    const bounds = L.latLngBounds();

    roads.forEach((road, slot) => {
      const layers = [];
      road.g.forEach(line => {
        const points = coordinateLine(line);
        points.forEach(point => bounds.extend(point));
        L.polyline(points, { renderer: highlightRenderer, color: "#fff", weight: 15, opacity: .96, lineCap: "round", lineJoin: "round", interactive: false }).addTo(highlightGroup);
        const colour = L.polyline(points, { renderer: highlightRenderer, className: "road-highlight", color: SLOT_STYLES[slot].colour, weight: 9, opacity: 1, lineCap: "round", lineJoin: "round", interactive: false }).addTo(highlightGroup);
        layers.push(colour);
      });
      state.layers.push(layers);
      const marker = L.marker(longestLinePoint(road), {
        interactive: true,
        keyboard: false,
        zIndexOffset: 900 + slot,
        icon: L.divIcon({ className: "drop-icon", html: targetHtml(slot), iconSize: [46, 46], iconAnchor: [23, 23] })
      }).addTo(markerGroup);
      marker.on("add", () => wireTarget(marker, slot));
      state.markers.push(marker);
    });

    const compact = window.matchMedia("(max-width: 760px)").matches;
    map.fitBounds(bounds.pad(compact ? .35 : .22), {
      padding: compact ? [50, 50] : [70, 70],
      maxZoom: compact ? 13.75 : 14.25,
      animate: false
    });
    spreadOverlappingMarkers(compact);
    updateMarkers();
  }

  function targetHtml(slot, resultClass = "") {
    const assigned = state?.assignments?.get(slot);
    const label = assigned ? `Marker ${slot + 1}, assigned ${escapeHtml(assigned)}. Activate to remove or replace.` : `Empty marker ${slot + 1}`;
    return `<button type="button" class="drop-target${assigned ? " assigned" : ""}${resultClass ? ` ${resultClass}` : ""}" style="${markerStyle(slot)}" data-slot="${slot}" aria-label="${label}"><span class="target-number">${slot + 1}</span>${assigned ? '<span class="target-assigned" aria-hidden="true">✓</span>' : ""}</button>`;
  }

  function wireTarget(marker, slot) {
    const target = marker.getElement()?.querySelector(".drop-target");
    if (!target) return;
    target.addEventListener("click", event => {
      event.stopPropagation();
      if (state.revealed) return;
      if (state.selectedName) assignRoad(slot, state.selectedName);
      else if (state.assignments.has(slot)) {
        const removed = state.assignments.get(slot);
        state.assignments.delete(slot);
        announce(`${removed} returned to the cards.`);
        renderCards();
        updateMarkers();
        updateSubmit();
      } else announce("Select a street name first.");
    });
    target.addEventListener("dragover", event => { if (!state.revealed) { event.preventDefault(); target.classList.add("drag-over"); } });
    target.addEventListener("dragleave", () => target.classList.remove("drag-over"));
    target.addEventListener("drop", event => {
      event.preventDefault();
      target.classList.remove("drag-over");
      const name = event.dataTransfer.getData("text/plain");
      if (name) assignRoad(slot, name);
    });
  }

  function updateMarkers() {
    state.markers.forEach((marker, slot) => {
      marker.setIcon(L.divIcon({ className: "drop-icon", html: targetHtml(slot), iconSize: [46, 46], iconAnchor: [23, 23] }));
      wireTarget(marker, slot);
    });
  }

  function renderCards() {
    const container = $("#road-cards");
    container.classList.remove("revealed-list");
    container.replaceChildren();
    const assignedSlots = new Map([...state.assignments].map(([slot, name]) => [name, slot]));
    for (const name of state.cardOrder) {
      const assignedSlot = assignedSlots.get(name);
      const isAssigned = assignedSlot != null;
      const card = document.createElement("button");
      card.type = "button";
      card.className = `road-card${state.selectedName === name ? " selected" : ""}${isAssigned ? " assigned-card" : ""}`;
      card.draggable = true;
      card.dataset.name = name;
      card.setAttribute("aria-pressed", state.selectedName === name ? "true" : "false");
      card.innerHTML = `<span class="grip" aria-hidden="true">⠿</span><span class="road-name">${escapeHtml(name)}</span>${isAssigned
        ? `<span class="card-slot" style="${markerStyle(assignedSlot)}">Marker ${assignedSlot + 1}</span>`
        : '<span class="select-hint">Select</span>'}`;
      card.addEventListener("click", () => selectCard(name));
      card.addEventListener("dragstart", event => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", name);
        card.classList.add("dragging");
        map.dragging.disable();
      });
      card.addEventListener("dragend", () => { card.classList.remove("dragging"); map.dragging.enable(); });
      card.addEventListener("pointerdown", event => startTouchDrag(event, card, name));
      container.append(card);
    }
  }

  function selectCard(name) {
    if (state.revealed) return;
    state.selectedName = state.selectedName === name ? null : name;
    renderCards();
    announce(state.selectedName ? `${name} selected. Choose a numbered marker.` : `${name} unselected.`);
  }

  function startTouchDrag(event, card, name) {
    if (event.pointerType === "mouse" || state.revealed) return;
    touchDrag = { id: event.pointerId, name, card, startX: event.clientX, startY: event.clientY, moved: false, ghost: null };
    card.setPointerCapture(event.pointerId);
    map.dragging.disable();
    card.addEventListener("pointermove", moveTouchDrag);
    card.addEventListener("pointerup", endTouchDrag, { once: true });
    card.addEventListener("pointercancel", endTouchDrag, { once: true });
  }

  function moveTouchDrag(event) {
    if (!touchDrag || event.pointerId !== touchDrag.id) return;
    if (!touchDrag.moved && Math.hypot(event.clientX - touchDrag.startX, event.clientY - touchDrag.startY) > 7) {
      touchDrag.moved = true;
      touchDrag.card.classList.add("dragging");
      touchDrag.ghost = touchDrag.card.cloneNode(true);
      touchDrag.ghost.classList.add("drag-ghost");
      document.body.append(touchDrag.ghost);
    }
    if (!touchDrag.moved) return;
    event.preventDefault();
    touchDrag.ghost.style.left = `${event.clientX}px`;
    touchDrag.ghost.style.top = `${event.clientY}px`;
    $$(".drop-target.drag-over").forEach(target => target.classList.remove("drag-over"));
    document.elementFromPoint(event.clientX, event.clientY)?.closest(".drop-target")?.classList.add("drag-over");
  }

  function endTouchDrag(event) {
    if (!touchDrag || event.pointerId !== touchDrag.id) return;
    const active = touchDrag;
    active.card.removeEventListener("pointermove", moveTouchDrag);
    active.card.classList.remove("dragging");
    active.ghost?.remove();
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest(".drop-target");
    $$(".drop-target.drag-over").forEach(item => item.classList.remove("drag-over"));
    map.dragging.enable();
    touchDrag = null;
    if (active.moved && target) assignRoad(Number(target.dataset.slot), active.name);
  }

  function assignRoad(slot, name) {
    for (const [assignedSlot, assignedName] of state.assignments) {
      if (assignedName === name) state.assignments.delete(assignedSlot);
    }
    const replaced = state.assignments.get(slot);
    state.assignments.set(slot, name);
    state.selectedName = null;
    announce(`${name} placed on marker ${slot + 1}.${replaced ? ` ${replaced} returned to the cards.` : ""}`);
    renderCards();
    updateMarkers();
    updateSubmit();
  }

  function updateSubmit() {
    const count = state.assignments.size;
    $("#assignment-count").textContent = `${count} / ${STREETS_PER_ROUND} placed`;
    const submit = $("#submit-answers");
    submit.disabled = count !== STREETS_PER_ROUND;
    submit.textContent = count === STREETS_PER_ROUND ? "Check my answers" : `Place all ${STREETS_PER_ROUND} names`;
  }

  function updateProgress() {
    $("#round-kicker").textContent = `Round ${state.roundIndex + 1} of ${ROUND_COUNT}`;
    $("#score-display").textContent = `${state.score} / ${TOTAL_STREETS}`;
    $("#round-progress").innerHTML = Array.from({ length: ROUND_COUNT }, (_, index) => `<span class="round-dot ${index < state.roundIndex ? "done" : index === state.roundIndex ? "active" : ""}"></span>`).join("");
  }

  function beginRound() {
    state.assignments = new Map();
    state.selectedName = null;
    state.revealed = false;
    state.cardOrder = shuffle(state.rounds[state.roundIndex].map(road => road.n), state.random);
    $("#submit-answers").hidden = false;
    $("#next-round").hidden = true;
    $("#round-result").hidden = true;
    $("#map-hint").hidden = false;
    $("#answer-help").textContent = "Drag each name onto a marker, or select a card and then a marker.";
    renderMapKey();
    updateProgress();
    renderCards();
    updateSubmit();
    drawRound();
  }

  function revealRound(timedOut = false) {
    if (state.revealed || state.finished) return;
    state.revealed = true;
    const roads = state.rounds[state.roundIndex];
    const result = roads.map((road, slot) => state.assignments.get(slot) === road.n);
    const correct = result.filter(Boolean).length;
    state.score += correct;
    state.results.push(result);
    $("#score-display").textContent = `${state.score} / ${TOTAL_STREETS}`;
    $("#submit-answers").hidden = true;
    $("#map-hint").hidden = true;
    const roadCards = $("#road-cards");
    roadCards.classList.add("revealed-list");
    roadCards.innerHTML = roads.map((road, slot) => `<div class="reveal-answer ${result[slot] ? "correct" : "incorrect"}" style="${markerStyle(slot)}">
      <span class="reveal-number">${slot + 1}</span><span class="road-name">${escapeHtml(road.n)}</span><span class="reveal-status" aria-label="${result[slot] ? "Correct" : "Incorrect"}">${result[slot] ? "✓" : "×"}</span>
    </div>`).join("");

    roads.forEach((road, slot) => {
      const answer = state.assignments.get(slot);
      const status = result[slot] ? "correct" : "incorrect";
      state.layers[slot].forEach(layer => layer.setStyle({ color: SLOT_STYLES[slot].colour, weight: 10 }));
      const label = result[slot] ? road.n : `${road.n}${answer ? ` (not ${answer})` : ""}`;
      const html = `<button type="button" class="drop-target assigned revealed ${status}" style="${markerStyle(slot)}" aria-label="Marker ${slot + 1}: ${escapeHtml(label)}"><span class="target-number">${slot + 1}</span><span class="target-status" aria-hidden="true">${result[slot] ? "✓" : "×"}</span></button>`;
      state.markers[slot].setIcon(L.divIcon({ className: "drop-icon", html, iconSize: [46, 46], iconAnchor: [23, 23] }));
    });

    const resultBox = $("#round-result");
    resultBox.innerHTML = `<strong>${timedOut ? "Time is up" : `${correct} of ${STREETS_PER_ROUND} correct`}</strong>`;
    resultBox.hidden = false;
    $("#answer-help").textContent = result.every(Boolean) ? `Perfect round! All ${STREETS_PER_ROUND} streets were matched.` : "The correct names are now shown on the map.";
    announce(`${correct} of ${STREETS_PER_ROUND} correct. The correct street names are now shown.`);

    if (timedOut) {
      for (let index = state.roundIndex + 1; index < ROUND_COUNT; index += 1) state.results.push(Array(STREETS_PER_ROUND).fill(false));
      window.setTimeout(finishGame, 1800);
    } else {
      const next = $("#next-round");
      next.hidden = false;
      next.textContent = state.roundIndex === ROUND_COUNT - 1 ? "See final score" : "Next round";
    }
  }

  function nextRound() {
    if (state.roundIndex === ROUND_COUNT - 1) finishGame();
    else { state.roundIndex += 1; beginRound(); }
  }

  function startTimer() {
    clearInterval(ticker);
    if (!state.timerEnabled) {
      $("#timer-box").hidden = true;
      return;
    }
    $("#timer-box").hidden = false;
    state.deadline = Date.now() + GAME_SECONDS * 1000;
    ticker = window.setInterval(updateTimer, 250);
    updateTimer();
  }

  function updateTimer() {
    if (!state || state.finished) return;
    const remaining = Math.max(0, state.deadline - Date.now());
    const seconds = Math.ceil(remaining / 1000);
    $("#timer-display").textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    $("#timer-box").classList.toggle("urgent", seconds <= 30);
    if (remaining <= 0) {
      clearInterval(ticker);
      if (!state.revealed) revealRound(true);
      else finishGame();
    }
  }

  function elapsedSeconds() {
    return Math.max(0, Math.round((Date.now() - state.startedAt) / 1000));
  }

  function formatTime(seconds) {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  async function startGame(options) {
    const seed = options.seed ?? crypto.getRandomValues(new Uint32Array(1))[0];
    const random = mulberry32(seed ^ 0xA53C91);
    state = {
      mode: options.mode, difficulty: options.difficulty, timerEnabled: options.timerEnabled,
      seed, random, rounds: createRounds(options.difficulty, seed), roundIndex: 0, score: 0,
      results: [], assignments: new Map(), selectedName: null, revealed: false, finished: false,
      startedAt: Date.now(), deadline: null, layers: [], markers: []
    };
    showScreen("game");
    $("#game-mode").textContent = options.mode === "daily" ? "Daily challenge" : "Practice mode";
    $("#game-difficulty").textContent = options.difficulty[0].toUpperCase() + options.difficulty.slice(1);
    $("#map-hint").textContent = "Drawing the map…";
    await contextReady;
    if (!state || state.seed !== seed) return;
    map.invalidateSize(false);
    $("#map-hint").innerHTML = '<span aria-hidden="true">↕</span> Drag a street name to a numbered marker';
    state.startedAt = Date.now();
    beginRound();
    startTimer();
  }

  function finishGame() {
    if (!state || state.finished) return;
    state.finished = true;
    clearInterval(ticker);
    const time = state.timerEnabled ? Math.min(GAME_SECONDS, elapsedSeconds()) : elapsedSeconds();
    const resultRecord = {
      version: APP_VERSION, date: state.mode === "daily" ? londonDate() : null,
      score: state.score, time, difficulty: state.difficulty, results: state.results
    };
    const store = getStore();
    const isNewDaily = state.mode !== "daily" || !store.daily[resultRecord.date];
    if (isNewDaily) {
      store.games += 1;
      store.totalScore += state.score;
      store.best = Math.max(store.best, state.score);
    }
    if (state.mode === "daily" && !store.daily[resultRecord.date]) {
      store.daily[resultRecord.date] = resultRecord;
      store.streak = store.lastDaily === addCalendarDays(resultRecord.date, -1) ? store.streak + 1 : 1;
      store.bestStreak = Math.max(store.bestStreak, store.streak);
      store.lastDaily = resultRecord.date;
    }
    saveStore(store);
    showEnd(resultRecord, store);
  }

  function showEnd(result, store = getStore()) {
    clearInterval(ticker);
    showScreen("end");
    const daily = result.date != null;
    const score = result.score;
    $("#end-kicker").textContent = daily ? "Daily challenge complete" : `${result.difficulty[0].toUpperCase() + result.difficulty.slice(1)} practice complete`;
    $("#end-title").textContent = score === TOTAL_STREETS ? "Perfectly placed!" : score >= 12 ? "Nicely navigated!" : score >= 7 ? "Finding your way!" : "Every street helps!";
    $("#end-message").textContent = score === TOTAL_STREETS ? `${TOTAL_STREETS} out of ${TOTAL_STREETS} — Stevenage has no secrets from you.` : "Come back tomorrow or practise another set of streets.";
    $("#final-score").textContent = score;
    $("#final-accuracy").textContent = `${Math.round(score / TOTAL_STREETS * 100)}%`;
    $("#final-time").textContent = formatTime(result.time);
    $("#final-best").textContent = `${store.best} / ${TOTAL_STREETS}`;
    $("#final-streak").textContent = store.streak;
    $("#final-streak-box").hidden = !daily;
    $("#score-ring").style.setProperty("--score-angle", `${score / TOTAL_STREETS * 360}deg`);
    $("#round-summary").innerHTML = result.results.slice(0, ROUND_COUNT).map((round, index) => `<div class="summary-round"><small>Round ${index + 1}</small><div class="summary-dots">${round.map(correct => `<span class="${correct ? "correct" : ""}"></span>`).join("")}</div></div>`).join("");
    $("#copy-status").textContent = "";
    $("#share-results").onclick = () => copyResults(result, store.streak);
    updateHome();
  }

  async function copyResults(result, streak) {
    const title = result.date ? `Daily ${result.date}` : `${result.difficulty[0].toUpperCase() + result.difficulty.slice(1)} practice`;
    const rows = result.results.slice(0, ROUND_COUNT).map(round => round.map(correct => correct ? "🟩" : "🟥").join(""));
    const text = ["Stevenage Street Challenge", title, `${result.score}/${TOTAL_STREETS} · ${formatTime(result.time)}`, ...rows, ...(result.date ? [`🔥 ${streak} day streak`] : []), location.href].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      $("#copy-status").textContent = "Results copied — no answers included.";
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
      $("#copy-status").textContent = "Results copied — no answers included.";
    }
  }

  function updateHome() {
    const store = getStore();
    $("#stat-played").textContent = store.games;
    $("#stat-average").textContent = store.games ? `${(store.totalScore / store.games).toFixed(1)} / ${TOTAL_STREETS}` : "—";
    $("#stat-best").textContent = store.games ? `${store.best} / ${TOTAL_STREETS}` : "—";
    $("#stat-streak").textContent = store.streak;
    $("#games-badge").textContent = store.games ? `${store.games} game${store.games === 1 ? "" : "s"} saved` : "No games yet";
    const today = londonDate();
    const completed = store.daily[today];
    const button = $("#play-daily");
    button.querySelector("span").textContent = completed ? "View today’s result" : "Play today’s challenge";
    button.querySelector("small").textContent = completed ? `${completed.score} / ${TOTAL_STREETS} · completed on this device` : "Same map for everyone · 5 minutes";
    $("#daily-status").textContent = completed ? `Next challenge in ${formatCountdown(londonMidnightUtc(addCalendarDays(today, 1)) - Date.now())}` : "A fresh daily challenge is waiting.";
  }

  function showScreen(name) {
    $("#home-screen").hidden = name !== "home";
    $("#game-screen").hidden = name !== "game";
    $("#end-screen").hidden = name !== "end";
    $("#site-header").hidden = name === "game";
    $("#site-footer").hidden = name === "game";
    document.body.classList.toggle("game-active", name === "game");
    window.scrollTo(0, 0);
  }

  function leaveGame() {
    clearInterval(ticker);
    state = null;
    showScreen("home");
    updateHome();
  }

  function announce(message) { $("#announcer").textContent = message; }

  function wireInterface() {
    $("#brand-home").addEventListener("click", event => { event.preventDefault(); leaveGame(); });
    $("#practice-jump").addEventListener("click", () => $("#practice-panel").scrollIntoView({ behavior: "smooth", block: "center" }));
    $("#play-practice").addEventListener("click", () => startGame({
      mode: "practice", difficulty: document.querySelector('input[name="difficulty"]:checked').value,
      timerEnabled: $("#practice-timer").checked
    }));
    $("#play-daily").addEventListener("click", () => {
      const today = londonDate();
      const saved = getStore().daily[today];
      if (saved) showEnd(saved);
      else startGame({ mode: "daily", difficulty: "mixed", timerEnabled: true, seed: hashString(`daily:${today}:v2`) });
    });
    $("#submit-answers").addEventListener("click", () => revealRound(false));
    $("#next-round").addEventListener("click", nextRound);
    $("#exit-button").addEventListener("click", leaveGame);
    $("#restart-button").addEventListener("click", () => {
      const options = { mode: state.mode, difficulty: state.difficulty, timerEnabled: state.timerEnabled, seed: state.mode === "daily" ? state.seed : undefined };
      startGame(options);
    });
    $("#fullscreen-button").addEventListener("click", async () => {
      try {
        if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
        else await document.exitFullscreen();
      } catch { announce("Full screen is not available in this browser."); }
    });
    $("#play-again").addEventListener("click", () => startGame({ mode: "practice", difficulty: "mixed", timerEnabled: false }));
    $("#back-home").addEventListener("click", leaveGame);
    $$('[data-dialog]').forEach(button => button.addEventListener("click", () => $(`#${button.dataset.dialog}`).showModal()));
    $$('dialog').forEach(dialog => dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); }));
    document.addEventListener("fullscreenchange", () => {
      $("#fullscreen-button").setAttribute("aria-label", document.fullscreenElement ? "Exit full screen" : "Enter full screen");
      window.setTimeout(() => map?.invalidateSize(false), 120);
    });
    window.setInterval(() => { if (!$("#home-screen").hidden) updateHome(); }, 1000);
  }

  async function initialise() {
    wireInterface();
    updateHome();
    try {
      const response = await fetch("data/map-data.json");
      if (!response.ok) throw new Error(`Map data returned ${response.status}`);
      mapData = await response.json();
      if (!mapData.roads?.length) throw new Error("No playable streets were found in the map data.");
      initialiseMap();
      $("#loading").classList.add("done");
    } catch (error) {
      $("#loading").innerHTML = `<div class="brand-mark brand-mark--large" aria-hidden="true"><span></span></div><p>We couldn’t load the Stevenage map.</p><small>${escapeHtml(error.message)}</small><button class="button button--primary" onclick="location.reload()">Try again</button>`;
    }
  }

  initialise();
})();

