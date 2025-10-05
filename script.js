/**
 * Vestiary client-side controller
 * --------------------------------------------------
 * Handles data persistence via localStorage, image optimisation for uploads,
 * and dynamic UI behaviours for the Closet and Saved Outfits pages.
 */

const STORAGE_KEYS = {
  closet: "vestiary-closet-items",
  outfits: "vestiary-saved-outfits",
};

const DATE_FORMAT = {
  month: "short",
  day: "numeric",
  year: "numeric",
};

// Central place to tweak how aggressively we shrink closet/outfit photos
const IMAGE_OPTIMIZATION = {
  maxDimension: 960,
  fallbackDimension: 720,
  quality: 0.78,
  fallbackQuality: 0.7,
  maxSizeBytes: 1.6 * 1024 * 1024,
};

// Avoid repeating the alert copy each time a large upload slips through
const LARGE_IMAGE_HINT = "This photo is still quite large. Try cropping or choosing a smaller image so it saves reliably.";

let hasShownLargeImageHint = false;

/**
 * Safely read a JSON array from localStorage.
 * Falls back to an empty list when the data is missing or corrupted.
 */
function readCollection(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.warn(`Unable to read ${key} from storage`, error);
    return [];
  }
}

/**
 * Persist an array back into localStorage.
 * Returns false when the browser refuses writes (e.g., quota exceeded).
 */
function writeCollection(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.warn(`Unable to write ${key} to storage`, error);
    return false;
  }
}

// Lightweight alert until we build a friendlier notification surface.
function notifyStorageIssue() {
  window.alert("Storage is full, so this photo can't be saved. Remove older images or add a smaller picture and try again.");
}

/**
 * Wrap FileReader so callers can await the data URL representation of a file.
 */
function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Unable to read file"));
    reader.readAsDataURL(file);
  });
}

/**
 * Convert a data URL string back into an <img> element we can draw to canvas.
 */
function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Unable to load image"));
    image.src = dataUrl;
  });
}

// Given the original image size, calculate a balanced max-dimension fit
function getScaledDimensions(image, maxDimension) {
  const { width, height } = image;
  if (width <= maxDimension && height <= maxDimension) {
    return { width, height };
  }
  const aspect = width / height;
  if (aspect > 1) {
    return { width: maxDimension, height: Math.round(maxDimension / aspect) };
  }
  return { width: Math.round(maxDimension * aspect), height: maxDimension };
}

// Rough byte-length conversion so we can sanity-check data URLs
function estimateBase64Bytes(dataUrl) {
  if (!dataUrl) {
    return 0;
  }
  const commaIndex = dataUrl.indexOf(",");
  const encoded = commaIndex === -1 ? dataUrl : dataUrl.slice(commaIndex + 1);
  return Math.floor((encoded.length * 3) / 4);
}

/**
 * Reads an uploaded image, optionally downscaling/compressing it before storage.
 * Keeps data URLs modest so our localStorage usage stays within limits.
 */
async function convertFileToDataUrl(file, options = {}) {
  const {
    maxDimension = IMAGE_OPTIMIZATION.maxDimension,
    quality = IMAGE_OPTIMIZATION.quality,
    sizeLimit = IMAGE_OPTIMIZATION.maxSizeBytes,
  } = options;
  const base64 = await readFileAsDataUrl(file);

  if (!file.type.startsWith("image/")) {
    return base64;
  }

  const mimeType = file.type === "image/png" ? "image/png" : "image/jpeg";

  const renderToDataUrl = (image, dimension, encodeQuality) => {
    const { width, height } = getScaledDimensions(image, dimension);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL(mimeType, mimeType === "image/jpeg" ? encodeQuality : undefined);
  };

  try {
    const image = await loadImage(base64);
    // First pass: shrink to the preferred bounding box + quality
    let optimized = renderToDataUrl(image, maxDimension, quality);

    if (!optimized || optimized.length >= base64.length) {
      optimized = base64;
    }

    if (estimateBase64Bytes(optimized) > sizeLimit) {
      // Second pass: tighten dimensions/quality to squeeze oversized uploads
      const tighter = renderToDataUrl(
        image,
        Math.min(IMAGE_OPTIMIZATION.fallbackDimension, maxDimension),
        mimeType === "image/jpeg" ? IMAGE_OPTIMIZATION.fallbackQuality : quality
      );
      if (tighter && tighter.length < optimized.length) {
        optimized = tighter;
      }
    }

    if (estimateBase64Bytes(optimized) > sizeLimit && !hasShownLargeImageHint) {
      // Show a gentle heads-up so the user knows why saving may fail later
      window.alert(LARGE_IMAGE_HINT);
      hasShownLargeImageHint = true;
    }

    return optimized;
  } catch (error) {
    console.warn("Unable to optimize image", error);
  }

  return base64;
}

// Utility helpers ----------------------------------------------------------

// Convert user-friendly labels (e.g., dropdown values) into Title Case strings
function toTitleCase(value) {
  if (!value) {
    return "";
  }
  return value
    .toString()
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim();
}

// Turn stored season tokens into readable labels for the UI
function formatSeason(value) {
  if (!value || value === "all") {
    return "All Season";
  }
  return toTitleCase(value);
}

// Strip a Date object down to midnight so day-to-day comparisons behave
function startOfDay(date) {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

/**
 * Lightweight date helpers to support "worn today" labelling.
 * Both closet and outfit flows share these utilities.
 */
function isToday(value) {
  if (!value) {
    return false;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  return startOfDay(parsed) === startOfDay(new Date());
}

/**
 * Translate a stored ISO timestamp into human-friendly helper text.
 */
function formatLastWorn(value) {
  if (!value) {
    return "Last worn: —";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return "Last worn: —";
  }
  const diffDays = Math.round((startOfDay(new Date()) - startOfDay(parsed)) / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    return "Last worn: Today";
  }
  if (diffDays === 1) {
    return "Last worn: Yesterday";
  }
  if (diffDays > 1 && diffDays < 7) {
    return `Last worn: ${diffDays} days ago`;
  }

  return `Last worn: ${parsed.toLocaleDateString(undefined, DATE_FORMAT)}`;
}

/**
 * Parse a date string to its millisecond value (or 0 when unavailable).
 * Used for sort comparisons where missing data should fall to the bottom.
 */
function getTimestamp(value) {
  if (!value) {
    return 0;
  }
  const parsed = new Date(value);
  const time = parsed.getTime();
  return Number.isNaN(time) ? 0 : time;
}

/**
 * Remove any existing preview image and free the associated object URL.
 */
function clearImagePreview(previewEl) {
  if (!previewEl) {
    return;
  }
  if (previewEl.dataset.objectUrl) {
    URL.revokeObjectURL(previewEl.dataset.objectUrl);
    delete previewEl.dataset.objectUrl;
  }
  previewEl.innerHTML = "";
}

/**
 * Show a temporary preview for newly selected photos inside the form.
 */
function attachImagePreview(inputEl, previewEl) {
  if (!inputEl || !previewEl) {
    return;
  }

  inputEl.addEventListener("change", () => {
    clearImagePreview(previewEl);
    const [file] = inputEl.files || [];
    if (!file) {
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    previewEl.innerHTML = `<img src="${objectUrl}" alt="Selected preview" />`;
    previewEl.dataset.objectUrl = objectUrl;
  });
}

/**
 * Toggle visibility for the "empty state" helper text on collection grids.
 */
function toggleEmptyState(element, hasItems) {
  if (!element) {
    return;
  }
  element.hidden = hasItems;
}

// Wire up the closet UI, including list rendering, filters, and edit modal state
function setupClosetPage() {
  // Grab every DOM dependency up front so we can bail gracefully in error cases
  const form = document.getElementById("add-item-form");
  const list = document.getElementById("closet-items");
  const template = document.getElementById("closet-item-template");
  const emptyState = document.getElementById("closet-empty-state");
  const modal = document.getElementById("item-modal");
  const openButton = document.getElementById("open-item-modal");
  if (!form || !list || !template || !modal || !openButton) {
    return;
  }

  const nameInput = document.getElementById("item-name");
  const typeInput = document.getElementById("item-type");
  const colorInput = document.getElementById("item-color");
  const seasonInput = document.getElementById("item-season");
  const imageInput = document.getElementById("item-image");
  const previewEl = document.getElementById("item-image-preview");
  const wornControlsRow = document.getElementById("item-worn-controls");
  const wornText = document.getElementById("item-last-worn-text");
  const toggleWornBtn = document.getElementById("item-toggle-worn-btn");

  // Mirror the add-item preview behaviour for edits
  attachImagePreview(imageInput, previewEl);

  // Track editing state so the modal and card info stay in sync
  let editingItemId = null;
  let editingImageData = "";
  let editingLastWorn = null;
  let activeInfoWrapper = null;

  // Track which card's detail panel should show editing scroll behaviour
  function setActiveInfo(wrapper) {
    // Only one card at a time should expose the scrollable detail area
    if (activeInfoWrapper && activeInfoWrapper !== wrapper) {
      activeInfoWrapper.classList.remove("is-editing");
      activeInfoWrapper.hidden = true;
      const parentCard = activeInfoWrapper.closest("article");
      if (parentCard) {
        parentCard.dataset.expanded = "false";
        const summary = parentCard.querySelector(".card-summary");
        if (summary) {
          summary.setAttribute("aria-expanded", "false");
        }
      }
    }
    activeInfoWrapper = wrapper || null;
    if (activeInfoWrapper) {
      activeInfoWrapper.classList.add("is-editing");
      activeInfoWrapper.hidden = false;
    }
  }

  // Centralize open/close logic so every entry point behaves the same
  function openModal(targetModal) {
    targetModal.setAttribute("aria-hidden", "false");
    targetModal.classList.add("is-visible");
    nameInput.focus();
  }

  // Load persisted items, ensuring the optional lastWorn flag always exists
  let closetItems = readCollection(STORAGE_KEYS.closet);
  closetItems = closetItems.map((item) => ({
    lastWorn: null,
    ...item,
  }));
  writeCollection(STORAGE_KEYS.closet, closetItems);

  function updateWornUI() {
    if (!wornControlsRow || !wornText) {
      return;
    }
    const isEditing = editingItemId !== null;
    wornControlsRow.hidden = !isEditing;
    if (!isEditing) {
      return;
    }
    // Refresh helper text + toggle styling any time the last worn state changes
    wornText.textContent = formatLastWorn(editingLastWorn);
    if (toggleWornBtn) {
      const markedToday = Boolean(editingLastWorn && isToday(editingLastWorn));
      toggleWornBtn.classList.toggle("is-active", markedToday);
      // Give the user a hint that the same control also clears today's mark
      toggleWornBtn.textContent = markedToday ? "Marked Today • Tap to clear" : "Mark Worn Today";
    }
  }

  // Reset the modal to its default "add new" state in between sessions
  function clearForm() {
    form.reset();
    clearImagePreview(previewEl);
    if (imageInput) {
      imageInput.value = "";
      imageInput.required = true;
    }
    if (form) {
      form.classList.remove("is-editing");
    }
    setActiveInfo(null);
  }

  // Forget which card we were editing and clear any editing-only visuals
  function resetEditingState() {
    editingItemId = null;
    editingImageData = "";
    editingLastWorn = null;
    if (toggleWornBtn) {
      toggleWornBtn.classList.remove("is-active");
    }
    if (form) {
      form.classList.remove("is-editing");
    }
    updateWornUI();
    setActiveInfo(null);
  }

  function closeModal(targetModal) {
    targetModal.setAttribute("aria-hidden", "true");
    targetModal.classList.remove("is-visible");
    clearForm();
    resetEditingState();
    openButton.focus();
  }

  // Close buttons (X icon, backdrop) all route through the same handler
  const closeElements = modal.querySelectorAll("[data-close='item-modal']");
  closeElements.forEach((el) => {
    el.addEventListener("click", () => closeModal(modal));
  });

  modal.addEventListener("click", (event) => {
    if (event.target === modal) {
      closeModal(modal);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && modal.classList.contains("is-visible")) {
      closeModal(modal);
    }
  });

  // Kick off a fresh creation flow when the floating action button is clicked
  function startCreate() {
    clearForm();
    resetEditingState();
    if (form) {
      form.classList.remove("is-editing");
    }
    setActiveInfo(null);
    openModal(modal);
  }

  // Populate the form with an existing card so the user can tweak details
  function startEdit(item, infoWrapper) {
    clearForm();
    editingItemId = item.id;
    editingImageData = item.imageData;
    editingLastWorn = item.lastWorn || null;
    if (nameInput) {
      nameInput.value = item.name;
    }
    if (typeInput) {
      typeInput.value = item.type || "";
    }
    if (colorInput) {
      colorInput.value = item.color || "";
    }
    if (seasonInput) {
      seasonInput.value = item.season || "all";
    }
    if (previewEl) {
      previewEl.innerHTML = `<img src="${item.imageData}" alt="${item.name} preview" />`;
    }
    if (imageInput) {
      imageInput.required = false;
    }
    if (form) {
      form.classList.add("is-editing");
    }
    if (infoWrapper) {
      infoWrapper.hidden = false;
      const card = infoWrapper.closest("article");
      if (card) {
        card.dataset.expanded = "true";
        const summary = card.querySelector(".card-summary");
        if (summary) {
          summary.setAttribute("aria-expanded", "true");
        }
      }
    }
    setActiveInfo(infoWrapper || null);
    updateWornUI();
    openModal(modal);
  }

  openButton.addEventListener("click", startCreate);

  if (toggleWornBtn) {
    toggleWornBtn.addEventListener("click", () => {
      const markedToday = Boolean(editingLastWorn && isToday(editingLastWorn));
      // Toggle between "worn today" and "no date" while staying inside the modal
      editingLastWorn = markedToday ? null : new Date().toISOString();
      updateWornUI();
    });
  }

  // Track the current filter controls so we can re-render on change
  const filterState = {
    type: "all",
    season: "all",
    sort: "alphabetical",
  };
  // Cache references to the filter controls so we can read + respond to changes
  const filterTypeEl = document.getElementById("filter-type");
  const filterSeasonEl = document.getElementById("filter-season");
  const sortEl = document.getElementById("sort-items");

  if (filterTypeEl) {
    filterState.type = filterTypeEl.value;
    // Re-render the grid each time the filter dropdown changes
    filterTypeEl.addEventListener("change", () => {
      filterState.type = filterTypeEl.value;
      renderCloset();
    });
  }

  if (filterSeasonEl) {
    filterState.season = filterSeasonEl.value;
    // Keep the view in sync with the selected season filter
    filterSeasonEl.addEventListener("change", () => {
      filterState.season = filterSeasonEl.value;
      renderCloset();
    });
  }

  if (sortEl) {
    filterState.sort = sortEl.value;
    // Sorting can be changed independently of filters
    sortEl.addEventListener("change", () => {
      filterState.sort = sortEl.value;
      renderCloset();
    });
  }

  // Rebuild the closet grid based on filter and sort selections
  function renderCloset() {
    // Reset the active detail panel so edit-only scroll styling is cleared
    setActiveInfo(null);
    list.innerHTML = "";
    // Narrow the list to items that satisfy the active filters
    const filtered = closetItems.filter((item) => {
      const typeMatches = filterState.type === "all" || item.type === filterState.type;
      const seasonMatches = filterState.season === "all" || item.season === filterState.season;
      return typeMatches && seasonMatches;
    });

    // Sorting respects the dropdown: alphabetical vs worn recency
    // Copy before sort so we never mutate storage order
    const sorted = [...filtered].sort((a, b) => {
      if (filterState.sort === "alphabetical") {
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      }

      if (filterState.sort === "recently-worn") {
        const aTime = getTimestamp(a.lastWorn);
        const bTime = getTimestamp(b.lastWorn);
        if (aTime === bTime) {
          // Items worn equally recently fall back to newest addition first
          return new Date(b.createdAt) - new Date(a.createdAt);
        }
        // More recent timestamps should float to the top of the list
        return bTime - aTime;
      }

      if (filterState.sort === "not-recently-worn") {
        const aTime = getTimestamp(a.lastWorn);
        const bTime = getTimestamp(b.lastWorn);
        if (aTime === bTime) {
          return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
        }
        if (aTime === 0) {
          return -1;
        }
        if (bTime === 0) {
          return 1;
        }
        // Older timestamps should rise to the top when hunting for neglected items
        return aTime - bTime;
      }

      return new Date(b.createdAt) - new Date(a.createdAt);
    });

    toggleEmptyState(emptyState, sorted.length > 0);

    sorted.forEach((item) => {
      // Clone the template and fill in every dynamic field for this card
      const fragment = template.content.cloneNode(true);
      const card = fragment.querySelector("article");
      const imageEl = fragment.querySelector("img");
      const titleEl = fragment.querySelector("h3");
      const detailsEl = fragment.querySelector(".meta.details");
      const lastWornEl = fragment.querySelector(".meta.last-worn");
      const summaryEl = fragment.querySelector(".card-summary");
      const infoWrapper = fragment.querySelector(".card-info");
      const editButton = fragment.querySelector('[data-action="edit"]');
      const removeButton = fragment.querySelector('[data-action="remove"]');

      if (imageEl) {
        imageEl.src = item.imageData;
        imageEl.alt = `${item.name} photo`;
      }
      if (titleEl) {
        titleEl.textContent = item.name;
      }
      if (detailsEl) {
        const parts = [toTitleCase(item.type)];
        if (item.color) {
          parts.push(item.color);
        }
        parts.push(formatSeason(item.season));
        detailsEl.textContent = parts.join(", ");
      }
      if (lastWornEl) {
        lastWornEl.textContent = formatLastWorn(item.lastWorn);
      }

      const setExpanded = (expanded) => {
        if (!card) {
          return;
        }
        card.dataset.expanded = expanded ? "true" : "false";
        if (summaryEl) {
          summaryEl.setAttribute("aria-expanded", expanded ? "true" : "false");
        }
        if (infoWrapper) {
          infoWrapper.hidden = !expanded;
        }
      };

      setExpanded(false);

      const toggleDetails = () => {
        const isExpanded = card?.dataset.expanded === "true";
        setExpanded(!isExpanded);
      };

      if (summaryEl) {
        summaryEl.addEventListener("click", toggleDetails);
        summaryEl.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggleDetails();
          }
        });
      }

      if (editButton) {
        editButton.addEventListener("click", () => {
          startEdit(item, infoWrapper);
        });
      }
      if (removeButton) {
        removeButton.addEventListener("click", () => {
          const updatedItems = closetItems.filter((entry) => entry.id !== item.id);
          if (writeCollection(STORAGE_KEYS.closet, updatedItems)) {
            closetItems = updatedItems;
            renderCloset();
          } else {
            notifyStorageIssue();
          }
        });
      }

      if (card) {
        list.appendChild(fragment);
      }
    });
  }

  // Create or update a closet item using the unified modal form
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    // Gather all user-entered values so we can update storage in one pass
    const name = nameInput.value.trim();
    const type = typeInput.value;
    const color = colorInput.value.trim();
    const season = seasonInput.value || "all";
    const [file] = imageInput.files || [];
    const isEditing = Boolean(editingItemId);

    // Basic validation to spare the user from cryptic browser errors
    if (!name) {
      nameInput.focus();
      return;
    }
    if (!type) {
      typeInput.focus();
      return;
    }
    if (!isEditing && !file) {
      imageInput.focus();
      return;
    }

    // Default to the existing image unless a new file was provided
    let imageData = editingImageData;
    if (file) {
      try {
        imageData = await convertFileToDataUrl(file);
      } catch (error) {
        console.warn("Unable to prepare image", error);
        return;
      }
    }

    if (!imageData) {
      imageInput.focus();
      return;
    }

    let updatedItems;
    if (isEditing) {
      // Replace the matching record in-place and leave the rest untouched
      updatedItems = closetItems.map((entry) => {
        if (entry.id !== editingItemId) {
          return entry;
        }
        return {
          ...entry,
          name,
          type,
          color,
          season,
          imageData,
          lastWorn: editingLastWorn,
        };
      });
    } else {
      // Build a fresh item payload and prepend so new additions feel instant
      const newItem = {
        id: `item-${Date.now()}`,
        name,
        type,
        color,
        season,
        imageData,
        createdAt: new Date().toISOString(),
        lastWorn: editingLastWorn,
      };
      updatedItems = [newItem, ...closetItems];
    }

    if (!writeCollection(STORAGE_KEYS.closet, updatedItems)) {
      notifyStorageIssue();
      return;
    }

    closetItems = updatedItems;
    renderCloset();
    closeModal(modal);
  });

  renderCloset();
}

// Mirror the closet logic for outfits so the UX stays consistent between pages
function setupOutfitPage() {
  // Collect all DOM hooks required to operate the Saved Outfits flow
  const form = document.getElementById("add-outfit-form");
  const list = document.getElementById("outfit-cards");
  const template = document.getElementById("outfit-card-template");
  const emptyState = document.getElementById("outfit-empty-state");
  const modal = document.getElementById("outfit-modal");
  const openButton = document.getElementById("open-outfit-modal");
  if (!form || !list || !template || !modal || !openButton) {
    return;
  }

  const nameInput = document.getElementById("outfit-name");
  const occasionInput = document.getElementById("outfit-occasion-create");
  const seasonInput = document.getElementById("outfit-season-create");
  const notesInput = document.getElementById("outfit-notes");
  const imageInput = document.getElementById("outfit-image");
  const previewEl = document.getElementById("outfit-image-preview");
  const wornControlsRow = document.getElementById("outfit-worn-controls");
  const wornText = document.getElementById("outfit-last-worn-text");
  const toggleWornBtn = document.getElementById("outfit-toggle-worn-btn");

  // Reuse the same preview helper so the behaviour matches the closet modal
  attachImagePreview(imageInput, previewEl);

  // Persist which outfit is being edited so we can reuse the modal
  let editingOutfitId = null;
  let editingOutfitImage = "";
  let editingOutfitLastWorn = null;
  let activeInfoWrapper = null;

  // Same active-panel tracking as the closet flow
  function setActiveInfo(wrapper) {
    // Ensure only one card shows the scrollable edit state at any time
    if (activeInfoWrapper && activeInfoWrapper !== wrapper) {
      activeInfoWrapper.classList.remove("is-editing");
      activeInfoWrapper.hidden = true;
      const parentCard = activeInfoWrapper.closest("article");
      if (parentCard) {
        parentCard.dataset.expanded = "false";
        const summary = parentCard.querySelector(".card-summary");
        if (summary) {
          summary.setAttribute("aria-expanded", "false");
        }
      }
    }
    activeInfoWrapper = wrapper || null;
    if (activeInfoWrapper) {
      activeInfoWrapper.classList.add("is-editing");
      activeInfoWrapper.hidden = false;
    }
  }

  function openModal(targetModal) {
    targetModal.setAttribute("aria-hidden", "false");
    targetModal.classList.add("is-visible");
    nameInput.focus();
  }

  function updateWornUI() {
    if (!wornControlsRow || !wornText) {
      return;
    }
    const isEditing = editingOutfitId !== null;
    wornControlsRow.hidden = !isEditing;
    if (!isEditing) {
      return;
    }
    // Surface the current last-worn status right above the toggle button
    wornText.textContent = formatLastWorn(editingOutfitLastWorn);
    if (toggleWornBtn) {
      const markedToday = Boolean(editingOutfitLastWorn && isToday(editingOutfitLastWorn));
      toggleWornBtn.classList.toggle("is-active", markedToday);
      toggleWornBtn.textContent = markedToday ? "Marked Today • Tap to clear" : "Mark Worn Today";
    }
  }

  function clearForm() {
    form.reset();
    clearImagePreview(previewEl);
    if (imageInput) {
      imageInput.value = "";
      imageInput.required = true;
    }
    if (form) {
      form.classList.remove("is-editing");
    }
    setActiveInfo(null);
  }

  function resetEditingState() {
    editingOutfitId = null;
    editingOutfitImage = "";
    editingOutfitLastWorn = null;
    if (toggleWornBtn) {
      toggleWornBtn.classList.remove("is-active");
    }
    if (form) {
      form.classList.remove("is-editing");
    }
    updateWornUI();
    setActiveInfo(null);
  }

  function closeModal(targetModal) {
    targetModal.setAttribute("aria-hidden", "true");
    targetModal.classList.remove("is-visible");
    clearForm();
    resetEditingState();
    openButton.focus();
  }

  const closeElements = modal.querySelectorAll("[data-close='outfit-modal']");
  closeElements.forEach((el) => {
    el.addEventListener("click", () => closeModal(modal));
  });

  modal.addEventListener("click", (event) => {
    if (event.target === modal) {
      closeModal(modal);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && modal.classList.contains("is-visible")) {
      closeModal(modal);
    }
  });

  function startCreate() {
    clearForm();
    resetEditingState();
    if (form) {
      form.classList.remove("is-editing");
    }
    setActiveInfo(null);
    openModal(modal);
  }

  // Pre-fill the outfit modal with existing data and mark the card as editing
  function startEdit(outfit, infoWrapper) {
    clearForm();
    editingOutfitId = outfit.id;
    editingOutfitImage = outfit.imageData;
    editingOutfitLastWorn = outfit.lastWorn || null;
    nameInput.value = outfit.name;
    occasionInput.value = outfit.occasion || "";
    seasonInput.value = outfit.season || "all";
    notesInput.value = outfit.notes || "";
    if (previewEl) {
      previewEl.innerHTML = `<img src="${outfit.imageData}" alt="${outfit.name} preview" />`;
    }
    if (imageInput) {
      imageInput.required = false;
    }
    if (form) {
      form.classList.add("is-editing");
    }
    if (infoWrapper) {
      infoWrapper.hidden = false;
      const card = infoWrapper.closest("article");
      if (card) {
        card.dataset.expanded = "true";
        const summary = card.querySelector(".card-summary");
        if (summary) {
          summary.setAttribute("aria-expanded", "true");
        }
      }
    }
    setActiveInfo(infoWrapper || null);
    updateWornUI();
    openModal(modal);
  }

  openButton.addEventListener("click", startCreate);

  if (toggleWornBtn) {
    toggleWornBtn.addEventListener("click", () => {
      const markedToday = Boolean(editingOutfitLastWorn && isToday(editingOutfitLastWorn));
      // Same toggle behaviour as the closet modal
      editingOutfitLastWorn = markedToday ? null : new Date().toISOString();
      updateWornUI();
    });
  }

  let outfits = readCollection(STORAGE_KEYS.outfits);
  outfits = outfits.map((outfit) => ({
    lastWorn: null,
    ...outfit,
  }));
  writeCollection(STORAGE_KEYS.outfits, outfits);

  const filterState = {
    occasion: "all",
    season: "all",
    sort: "alphabetical",
  };
  // Outfit filters mirror closet behaviour (occasion, season, sort)
  const filterOccasionEl = document.getElementById("outfit-occasion");
  const filterSeasonEl = document.getElementById("outfit-season");
  const sortEl = document.getElementById("outfit-sort");

  if (filterOccasionEl) {
    filterState.occasion = filterOccasionEl.value;
    // React to occasion changes so the list stays relevant
    filterOccasionEl.addEventListener("change", () => {
      filterState.occasion = filterOccasionEl.value;
      renderOutfits();
    });
  }

  if (filterSeasonEl) {
    filterState.season = filterSeasonEl.value;
    // Season selector works the same way as the closet page
    filterSeasonEl.addEventListener("change", () => {
      filterState.season = filterSeasonEl.value;
      renderOutfits();
    });
  }

  if (sortEl) {
    filterState.sort = sortEl.value;
    // Always re-render after updating the sort order
    sortEl.addEventListener("change", () => {
      filterState.sort = sortEl.value;
      renderOutfits();
    });
  }

  function renderOutfits() {
    // Ensure only the actively edited card has the scrollable detail pane
    setActiveInfo(null);
    list.innerHTML = "";
    // Apply occasion/season filters before we consider ordering
    const filtered = outfits.filter((outfit) => {
      const occasionMatches = filterState.occasion === "all" || outfit.occasion === filterState.occasion;
      const seasonMatches = filterState.season === "all" || outfit.season === filterState.season;
      return occasionMatches && seasonMatches;
    });

    // Sort saved outfits using the same rules as closet items
    // Sort respects the dropdown selection while keeping alphabetical fallback
    const sorted = [...filtered].sort((a, b) => {
      if (filterState.sort === "alphabetical") {
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      }

      if (filterState.sort === "recently-worn") {
        const aTime = getTimestamp(a.lastWorn);
        const bTime = getTimestamp(b.lastWorn);
        if (aTime === bTime) {
          return new Date(b.createdAt) - new Date(a.createdAt);
        }
        // Keep most recently worn outfits at the top for easy access
        return bTime - aTime;
      }

      if (filterState.sort === "not-recently-worn") {
        const aTime = getTimestamp(a.lastWorn);
        const bTime = getTimestamp(b.lastWorn);
        if (aTime === bTime) {
          return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
        }
        if (aTime === 0) {
          return -1;
        }
        if (bTime === 0) {
          return 1;
        }
        // Otherwise surface outfits that haven't been worn in a while
        return aTime - bTime;
      }

      return new Date(b.createdAt) - new Date(a.createdAt);
    });

    toggleEmptyState(emptyState, sorted.length > 0);

    sorted.forEach((outfit) => {
      // Populate the shared outfit-card template with live data
      const fragment = template.content.cloneNode(true);
      const card = fragment.querySelector("article");
      const summaryEl = fragment.querySelector(".card-summary");
      const imageEl = fragment.querySelector("img");
      const titleEl = fragment.querySelector("h3");
      const detailsEl = fragment.querySelector(".meta.details");
      const lastWornEl = fragment.querySelector(".meta.last-worn");
      const notesEl = fragment.querySelector(".meta.notes");
      const infoWrapper = fragment.querySelector(".card-info");
      const editButton = fragment.querySelector('[data-action="edit"]');
      const removeButton = fragment.querySelector('[data-action="remove"]');

      if (imageEl) {
        imageEl.src = outfit.imageData;
        imageEl.alt = `${outfit.name} outfit photo`;
      }
      if (titleEl) {
        titleEl.textContent = outfit.name;
      }
      if (detailsEl) {
        const parts = [toTitleCase(outfit.occasion), formatSeason(outfit.season)];
        detailsEl.textContent = parts.join(", ");
      }
      if (lastWornEl) {
        lastWornEl.textContent = formatLastWorn(outfit.lastWorn);
      }
      if (notesEl) {
        if (outfit.notes) {
          notesEl.textContent = outfit.notes;
          notesEl.hidden = false;
        } else {
          notesEl.textContent = "";
          notesEl.hidden = true;
        }
      }

      const setExpanded = (expanded) => {
        if (!card) {
          return;
        }
        card.dataset.expanded = expanded ? "true" : "false";
        if (summaryEl) {
          summaryEl.setAttribute("aria-expanded", expanded ? "true" : "false");
        }
        if (infoWrapper) {
          infoWrapper.hidden = !expanded;
        }
      };

      setExpanded(false);

      const toggleDetails = () => {
        const isExpanded = card?.dataset.expanded === "true";
        setExpanded(!isExpanded);
      };

      if (summaryEl) {
        summaryEl.addEventListener("click", toggleDetails);
        summaryEl.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggleDetails();
          }
        });
      }

      if (editButton) {
        editButton.addEventListener("click", () => {
          startEdit(outfit, infoWrapper);
        });
      }
      if (removeButton) {
        removeButton.addEventListener("click", () => {
          const updatedOutfits = outfits.filter((entry) => entry.id !== outfit.id);
          if (writeCollection(STORAGE_KEYS.outfits, updatedOutfits)) {
            outfits = updatedOutfits;
            renderOutfits();
          } else {
            notifyStorageIssue();
          }
        });
      }

      if (card) {
        list.appendChild(fragment);
      }
    });
  }

  // Handle both creating and updating outfits through the same modal form
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    // Collect all user input values and basic form state
    const name = nameInput.value.trim();
    const occasion = occasionInput.value;
    const season = seasonInput.value || "all";
    const notes = notesInput.value.trim();
    const [file] = imageInput.files || [];
    const isEditing = Boolean(editingOutfitId);

    // Provide inline validation before spending time on image processing
    if (!name) {
      nameInput.focus();
      return;
    }
    if (!occasion) {
      occasionInput.focus();
      return;
    }
    if (!isEditing && !file) {
      imageInput.focus();
      return;
    }

    // Default to the existing image when editing unless the user picked a new file
    let imageData = editingOutfitImage;
    if (file) {
      try {
        imageData = await convertFileToDataUrl(file);
      } catch (error) {
        console.warn("Unable to prepare outfit image", error);
        return;
      }
    }

    if (!imageData) {
      imageInput.focus();
      return;
    }

    let updatedOutfits;
    if (isEditing) {
      // Replace the existing record while leaving other items untouched
      updatedOutfits = outfits.map((entry) => {
        if (entry.id !== editingOutfitId) {
          return entry;
        }
        return {
          ...entry,
          name,
          occasion,
          season,
          notes,
          imageData,
          lastWorn: editingOutfitLastWorn,
        };
      });
    } else {
      // Build a new outfit payload and prepend it to the collection
      const newOutfit = {
        id: `outfit-${Date.now()}`,
        name,
        occasion,
        season,
        notes,
        imageData,
        createdAt: new Date().toISOString(),
        lastWorn: editingOutfitLastWorn,
      };
      updatedOutfits = [newOutfit, ...outfits];
    }

    if (!writeCollection(STORAGE_KEYS.outfits, updatedOutfits)) {
      notifyStorageIssue();
      return;
    }

    outfits = updatedOutfits;
    renderOutfits();
    closeModal(modal);
  });

  renderOutfits();
}

// Kick off both page controllers once the DOM is ready
function initPage() {
  setupClosetPage();
  setupOutfitPage();
}

document.addEventListener("DOMContentLoaded", initPage);
