(function() {
	// src/utils/mediaSegments.ts
	function concat(parts) {
		const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
		let offset = 0;
		for (const part of parts) {
			result.set(part, offset);
			offset += part.length;
		}
		return result;
	}
	var viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	var EBML = 440786851;
	var SEGMENT = 408125543;
	var INFO = 357149030;
	var TIMECODE_SCALE = 2807729;
	var TRACKS = 374648427;
	var CLUSTER = 524531317;
	var TIMECODE = 231;
	/** Everything that may stand inside a cluster. */
	var CLUSTER_CHILDREN = /* @__PURE__ */ new Set([
		TIMECODE,
		163,
		160,
		171,
		167,
		22612,
		236,
		191
	]);
	/** "Segment" of an unknown length: pieces of the file follow one by one. */
	var OPEN_SEGMENT = Uint8Array.of(24, 83, 128, 103, 1, 255, 255, 255, 255, 255, 255, 255);
	var DEFAULT_TIMECODE_SCALE = 1e6;
	/** `null` if there are not enough bytes yet, `NaN` as an id for garbage. */
	function readElement(bytes, start) {
		if (start >= bytes.length) return null;
		const idLength = Math.clz32(bytes[start]) - 23;
		if (idLength > 4) return {
			id: NaN,
			dataStart: start,
			end: null
		};
		const sizeStart = start + idLength;
		if (sizeStart >= bytes.length) return null;
		const sizeLength = Math.clz32(bytes[sizeStart]) - 23;
		if (sizeLength > 8) return {
			id: NaN,
			dataStart: start,
			end: null
		};
		const dataStart = sizeStart + sizeLength;
		if (dataStart > bytes.length) return null;
		let id = 0;
		for (let i = start; i < sizeStart; i++) id = id * 256 + bytes[i];
		let size = bytes[sizeStart] & 255 >> sizeLength;
		let isUnknown = size === 255 >> sizeLength;
		for (let i = sizeStart + 1; i < dataStart; i++) {
			size = size * 256 + bytes[i];
			isUnknown &&= bytes[i] === 255;
		}
		return {
			id,
			dataStart,
			end: isUnknown ? null : dataStart + size
		};
	}
	function readNumber(bytes, start, end) {
		let value = 0;
		for (let i = start; i < end; i++) value = value * 256 + bytes[i];
		return value;
	}
	function findChild(bytes, start, end, id) {
		for (let at = start; at < end;) {
			const child = readElement(bytes, at);
			if (!child?.end || Number.isNaN(child.id)) return null;
			if (child.id === id) return readNumber(bytes, child.dataStart, child.end);
			at = child.end;
		}
		return null;
	}
	/** The end of a cluster of an unknown length: where something else begins. */
	function findClusterEnd(bytes, start) {
		for (let at = start;;) {
			const child = readElement(bytes, at);
			if (!child) return null;
			if (!CLUSTER_CHILDREN.has(child.id)) return at;
			if (child.end === null) return null;
			at = child.end;
		}
	}
	var WebmParser = class {
		pending = /* @__PURE__ */ new Uint8Array();
		header = null;
		info = null;
		init = null;
		timecodeScale = DEFAULT_TIMECODE_SCALE;
		reset() {
			this.pending = /* @__PURE__ */ new Uint8Array();
		}
		push(bytes) {
			this.pending = concat([this.pending, bytes]);
			const data = this.pending;
			const segments = [];
			let at = 0;
			while (true) {
				const element = readElement(data, at);
				if (!element) break;
				if (Number.isNaN(element.id)) {
					at = data.length;
					break;
				}
				if (element.id === SEGMENT) {
					at = element.dataStart;
					continue;
				}
				const end = element.end ?? (element.id === CLUSTER ? findClusterEnd(data, element.dataStart) : null);
				if (end === null || end > data.length) break;
				this.read(data, at, {
					...element,
					end
				}, segments);
				at = end;
			}
			this.pending = data.slice(at);
			return segments;
		}
		read(data, start, { id, dataStart, end }, segments) {
			if (id === EBML) {
				this.header = data.slice(start, end);
				this.info = null;
				this.init = null;
			} else if (id === INFO) {
				this.info = data.slice(start, end);
				this.timecodeScale = findChild(data, dataStart, end, TIMECODE_SCALE) ?? DEFAULT_TIMECODE_SCALE;
			} else if (id === TRACKS && this.header && this.info) this.init = concat([
				this.header,
				OPEN_SEGMENT,
				this.info,
				data.slice(start, end)
			]);
			else if (id === CLUSTER && this.init) {
				const timecode = findChild(data, dataStart, end, TIMECODE);
				if (timecode === null) return;
				segments.push({
					startSec: timecode * this.timecodeScale / 1e9,
					init: this.init,
					bytes: data.slice(start, end)
				});
			}
		}
	};
	function readBox(bytes, start) {
		if (start + 8 > bytes.length) return null;
		const view = viewOf(bytes);
		let size = view.getUint32(start);
		let dataStart = start + 8;
		if (size === 1) {
			if (start + 16 > bytes.length) return null;
			size = Number(view.getBigUint64(start + 8));
			dataStart = start + 16;
		}
		return {
			type: String.fromCharCode(...bytes.subarray(start + 4, start + 8)),
			dataStart,
			end: start + size
		};
	}
	function* childBoxes(bytes, start, end) {
		for (let at = start; at < end;) {
			const box = readBox(bytes, at);
			if (!box || box.end <= at || box.end > end) return;
			yield box;
			at = box.end;
		}
	}
	function findBox(bytes, parent, path) {
		let current = parent;
		let found = null;
		for (const type of path) {
			found = null;
			for (const box of childBoxes(bytes, current.dataStart, current.end)) if (box.type === type) {
				found = box;
				break;
			}
			if (!found) return null;
			current = found;
		}
		return found;
	}
	/** A 32-bit or, in version 1 of a box, a 64-bit number. */
	function readVersioned(bytes, { dataStart }, offset, isLong) {
		const view = viewOf(bytes);
		const version = view.getUint8(dataStart);
		const at = dataStart + (version === 1 ? offset.long : offset.short);
		return version === 1 && isLong ? Number(view.getBigUint64(at)) : view.getUint32(at);
	}
	var Mp4Parser = class {
		pending = /* @__PURE__ */ new Uint8Array();
		fileType = /* @__PURE__ */ new Uint8Array();
		init = null;
		timescale = 0;
		fragment = null;
		reset() {
			this.pending = /* @__PURE__ */ new Uint8Array();
			this.fragment = null;
		}
		push(bytes) {
			this.pending = concat([this.pending, bytes]);
			const data = this.pending;
			const segments = [];
			let at = 0;
			while (true) {
				const box = readBox(data, at);
				if (!box) break;
				if (box.end <= at) {
					at = data.length;
					break;
				}
				if (box.end > data.length) break;
				this.read(data, at, box, segments);
				at = box.end;
			}
			this.pending = data.slice(at);
			return segments;
		}
		read(data, start, box, segments) {
			const bytes = data.slice(start, box.end);
			if (box.type === "ftyp") this.fileType = bytes;
			else if (box.type === "moov") {
				const media = findBox(data, box, [
					"trak",
					"mdia",
					"mdhd"
				]);
				this.timescale = media ? readVersioned(data, media, {
					short: 12,
					long: 20
				}, false) : 0;
				this.init = concat([this.fileType, bytes]);
			} else if (box.type === "moof") {
				const time = findBox(data, box, ["traf", "tfdt"]);
				this.fragment = time && this.timescale > 0 ? {
					startSec: readVersioned(data, time, {
						short: 4,
						long: 4
					}, true) / this.timescale,
					bytes
				} : null;
			} else if (box.type === "mdat" && this.fragment && this.init) {
				segments.push({
					startSec: this.fragment.startSec,
					init: this.init,
					bytes: concat([this.fragment.bytes, bytes])
				});
				this.fragment = null;
			}
		}
	};
	/** `null` for anything but sound alone in WebM or MP4. */
	function createSegmentParser(mimeType) {
		if (/^audio\/webm\b/iu.test(mimeType)) return new WebmParser();
		if (/^audio\/mp4\b/iu.test(mimeType)) return new Mp4Parser();
		return null;
	}
	// src/utils/audioTap.ts
	/** More than ten minutes of sound. */
	var MAX_TRACK_BYTES = 16777216;
	var SAME_START_SEC = .05;
	var MAX_KNOWN_SOURCES = 40;
	function store(track, segment) {
		const { segments } = track;
		let index = segments.length;
		while (index > 0 && segments[index - 1].startSec > segment.startSec) index -= 1;
		for (const near of [index - 1, index]) {
			const known = segments[near];
			if (known && Math.abs(known.startSec - segment.startSec) < SAME_START_SEC) {
				track.size += segment.bytes.length - known.bytes.length;
				segments[near] = segment;
				return;
			}
		}
		segments.splice(index, 0, segment);
		track.size += segment.bytes.length;
		while (track.size > MAX_TRACK_BYTES && segments.length > 1) {
			const isLateHalf = segments.indexOf(segment) >= segments.length / 2;
			const [removed] = segments.splice(isLateHalf ? 0 : -1, 1);
			track.size -= removed.bytes.length;
		}
	}
	/** Runs once per page and never disturbs its player. */
	function installAudioTap(scope = globalThis) {
		const { MediaSource, SourceBuffer, URL } = scope;
		if (scope.__VOT_AUDIO_TAP__ || !MediaSource || !SourceBuffer) return;
		const registry = {
			sources: /* @__PURE__ */ new Map(),
			sounds: /* @__PURE__ */ new WeakMap()
		};
		Object.defineProperty(scope, "__VOT_AUDIO_TAP__", { value: registry });
		const inputs = /* @__PURE__ */ new WeakMap();
		const { createObjectURL } = URL;
		URL.createObjectURL = function(object) {
			const url = createObjectURL.call(this, object);
			if (object instanceof MediaSource) {
				registry.sources.set(url, new WeakRef(object));
				if (registry.sources.size > MAX_KNOWN_SOURCES) {
					for (const [known, source] of registry.sources) if (!source.deref()) registry.sources.delete(known);
				}
			}
			return url;
		};
		const { addSourceBuffer } = MediaSource.prototype;
		MediaSource.prototype.addSourceBuffer = function(type) {
			const input = addSourceBuffer.call(this, type);
			const parser = createSegmentParser(type);
			if (parser) {
				const track = {
					segments: [],
					size: 0
				};
				registry.sounds.set(this, [...registry.sounds.get(this) ?? [], track]);
				inputs.set(input, {
					track,
					parser
				});
			}
			return input;
		};
		const { appendBuffer, abort, changeType } = SourceBuffer.prototype;
		SourceBuffer.prototype.appendBuffer = function(data) {
			const input = inputs.get(this);
			const offsetSec = this.timestampOffset;
			appendBuffer.call(this, data);
			if (!input?.parser || this.mode === "sequence") return;
			try {
				const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
				for (const segment of input.parser.push(bytes)) {
					segment.startSec += offsetSec;
					store(input.track, segment);
				}
			} catch {
				input.parser = null;
			}
		};
		SourceBuffer.prototype.abort = function() {
			abort.call(this);
			inputs.get(this)?.parser?.reset();
		};
		if (changeType) SourceBuffer.prototype.changeType = function(type) {
			changeType.call(this, type);
			const input = inputs.get(this);
			if (input) input.parser = createSegmentParser(type);
		};
	}
	// src/freeExtension/tap.ts
	installAudioTap();
})();
