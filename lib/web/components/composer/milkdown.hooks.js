// Keep Milkdown/ProseMirror in the lazy build.ext bundle. Register server events before loading so opening/reply events can be replayed after initialization.
let editorModule;
function loadEditorModule(url) {
  return (editorModule ||= import(url));
}

// A composer mode without the editor (eg. a poll's question) takes the same insertion in a plain field marked `data-insert-at-cursor`, as typed markdown: an upload placed there as `![](upload:<ref>)` gets its URL at publish all the same.
// Here rather than in the editor bundle, which such a mode doesn't load.
// An insertion dispatched elsewhere (eg. on an upload preview's "Insert in text" button) goes to the plain field last written in, else to the editor, else to the first plain field.
const PLAIN_FIELD = "input[data-insert-at-cursor], textarea[data-insert-at-cursor]";
// A title or summary marked `data-insert-text-at-cursor` only takes plain text (eg. an emoji), and only while it's the field last written in: uploads and picked media still go to the text.
const TEXT_ONLY_FIELD = "input[data-insert-text-at-cursor], textarea[data-insert-text-at-cursor]";
const EDITOR = "#editor_milkdown_container";
// the drag data type carrying an upload preview's ref (the same in `milkdown_editor.js`, a separate bundle)
const UPLOAD_REF_TYPE = "application/x-bonfire-upload-ref";
// the drag data type carrying a media picker tile's media id (the same in `milkdown_editor.js`)
const PICKED_MEDIA_TYPE = "application/x-bonfire-picked-media";

// runs a media picker tile's Insert button, which places the file at the cursor and adds it to the uploads
const runPickedInsert = (mediaId) => {
  const button = document.querySelector(`[data-id=media_tile][data-media-id="${CSS.escape(mediaId)}"] [data-role=pick_insert]`);
  if (button) window.liveSocket?.execJS(button, button.getAttribute("phx-click"));
};

if (typeof document !== "undefined" && !window.__bonfireInsertAtCursor) {
  window.__bonfireInsertAtCursor = true;
  let lastField = null;
  let lastTextOnly = null;

  document.addEventListener("focusin", ({ target }) => {
    if (target?.matches?.(TEXT_ONLY_FIELD)) lastTextOnly = target;
    else if (target?.matches?.(PLAIN_FIELD)) {
      lastField = target;
      lastTextOnly = null;
    } else if (target?.closest?.(EDITOR)) lastField = lastTextOnly = null;
  });

  const insertInto = (field, text) => {
    const end = field.value.length;
    field.setRangeText(text, field.selectionStart ?? end, field.selectionEnd ?? end, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
  };

  // an upload's preview dragged into the text is placed as "Insert in text" places it, never as the preview's `blob:` URL (which only exists in this tab): its ref rides in the drag, for the editor (`milkdown_editor.js`) or a plain field here
  // a media picker tile dragged in is placed by its own Insert button, so it's placed as a click places it, and added to the uploads
  document.addEventListener("dragstart", (event) => {
    if (!event.dataTransfer) return;
    const entry = event.target?.closest?.("[data-role=upload_entry][data-ref]");
    if (entry) event.dataTransfer.setData(UPLOAD_REF_TYPE, entry.dataset.ref);
    const tile = event.target?.closest?.("[data-id=media_tile][data-media-id]");
    if (tile) event.dataTransfer.setData(PICKED_MEDIA_TYPE, tile.dataset.mediaId);
  });

  document.addEventListener("drop", (event) => {
    if (!event.target?.matches?.(PLAIN_FIELD)) return;
    const ref = event.dataTransfer?.getData(UPLOAD_REF_TYPE);
    const mediaId = event.dataTransfer?.getData(PICKED_MEDIA_TYPE);
    if (!ref && !mediaId) return;
    event.preventDefault();
    if (ref) return insertInto(event.target, `![](upload:${ref})`);
    // focused, it's the field the Insert goes to
    event.target.focus();
    runPickedInsert(mediaId);
  });

  document.addEventListener("bonfire:insert_at_cursor", (event) => {
    const target = event.target;
    const text = event.detail?.text;
    if (!text) return;
    if (target?.matches?.(PLAIN_FIELD)) return insertInto(target, text);
    // the editor's hook handles what's dispatched on it
    if (target?.closest?.(EDITOR)) return;

    // not one hidden since (its toggle in the toolbar) or removed
    if (!event.detail.markdown && lastTextOnly?.offsetParent) return insertInto(lastTextOnly, text);

    const field = lastField?.isConnected ? lastField : null;
    const editor = document.querySelector(EDITOR);
    if (field) insertInto(field, text);
    else if (editor) editor.dispatchEvent(new CustomEvent("bonfire:insert_at_cursor", { detail: event.detail, bubbles: true }));
    else {
      const first = document.querySelector(PLAIN_FIELD);
      if (first) insertInto(first, text);
    }
  });
}

const EDITOR_EVENTS = [
  "mention_suggestions",
  "smart_input:reset",
  "focus-editor",
  "insert_at_cursor",
];

export default {
  mounted() {
    this._destroyed = false;
    this._ready = false;
    this._eventQueue = [];

    // handled now if the editor is ready, else once it is
    const dispatch = (name, payload) => {
      if (this._ready && this._mod) {
        this._mod.handleServerEvent(this, name, payload);
      } else {
        this._eventQueue.push({ name, payload });
      }
    };

    for (const name of EDITOR_EVENTS) {
      this.handleEvent(name, (payload) => dispatch(name, payload));
    }

    // the same insertion from the page, without a server round trip (eg. an upload preview's "Insert in text")
    this.el.addEventListener("bonfire:insert_at_cursor", (event) => {
      dispatch("insert_at_cursor", event.detail || {});
      this.loadEditor();
    });

    this._loadStarted = false;
    this._onInteract = () => this.loadEditor();

    this._io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) this.loadEditor();
    });
    this._io.observe(this.el);
    this.el.addEventListener("focusin", this._onInteract);
    this.el.addEventListener("pointerdown", this._onInteract);
  },

  async loadEditor() {
    if (this._loadStarted || this._destroyed) return;
    this._loadStarted = true;
    this._teardownLazyTriggers();

    const bundleUrl =
      this.el.dataset.editorBundle ||
      new URL("/assets/milkdown_editor.js", window.location.origin).href;

    try {
      const mod = await loadEditorModule(bundleUrl);
      if (this._destroyed) return;
      this._mod = mod;
      await mod.mountEditor(this);
      if (this._destroyed) {
        mod.destroy(this);
        return;
      }

      this._ready = true;
      const queued = this._eventQueue;
      this._eventQueue = [];
      for (const { name, payload } of queued) {
        mod.handleServerEvent(this, name, payload);
      }
    } catch (e) {
      if (this._destroyed) return;
      await this._mod?.destroy?.(this);
      this._ready = false;
      console.error('milkdown: failed to initialize editor', e);
    }
  },

  _teardownLazyTriggers() {
    if (this._io) {
      this._io.disconnect();
      this._io = null;
    }
    if (this._onInteract) {
      this.el.removeEventListener("focusin", this._onInteract);
      this.el.removeEventListener("pointerdown", this._onInteract);
    }
  },

  reconnected() {
    this._mod?.reconnect?.(this);
  },

  destroyed() {
    this._destroyed = true;
    this._teardownLazyTriggers();
    this._eventQueue = [];
    this._mod?.destroy?.(this);
  },
};
