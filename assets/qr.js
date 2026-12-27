/*
 * Small offline QR Code encoder (byte mode, error-correction level M,
 * versions 1-10). Written for TP Free Tools so QR codes can be created
 * entirely on the user's device — the text typed is never sent anywhere.
 * Exposes: window.TPQR.encode(text) -> {size, modules} where modules is a
 * 2D array of booleans (true = dark), or null if the text is too long.
 */
(function (global) {
  "use strict";

  // Galois field GF(256) with primitive polynomial x^8+x^4+x^3+x^2+1 (0x11d)
  var EXP = new Array(512), LOG = new Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      EXP[i] = x; LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();
  function gmul(a, b) { return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]]; }

  // Reed-Solomon generator polynomial of the given degree.
  function rsGenerator(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1).fill(0);
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= gmul(poly[j], EXP[i]);
        next[j + 1] ^= poly[j];
      }
      poly = next;
    }
    return poly; // coefficients, lowest degree first, leading coeff last = 1
  }
  function rsRemainder(data, gen) {
    var degree = gen.length - 1;
    var result = new Array(degree).fill(0);
    for (var i = 0; i < data.length; i++) {
      var factor = data[i] ^ result.shift();
      result.push(0);
      for (var j = 0; j < degree; j++) {
        result[j] ^= gmul(gen[degree - 1 - j], factor);
      }
    }
    return result;
  }

  // Level M block table: [ecCodewordsPerBlock, [[blocks, dataCwEach], ...]]
  var BLOCKS_M = {
    1: [10, [[1, 16]]],
    2: [16, [[1, 28]]],
    3: [26, [[1, 44]]],
    4: [18, [[2, 32]]],
    5: [24, [[2, 43]]],
    6: [16, [[4, 27]]],
    7: [18, [[4, 31]]],
    8: [22, [[2, 38], [2, 39]]],
    9: [22, [[3, 36], [2, 37]]],
    10: [26, [[4, 43], [1, 44]]]
  };
  var ALIGN = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46],
    10: [6, 28, 50]
  };
  var REMAINDER_BITS = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 };

  function utf8Bytes(str) {
    var bytes = [], i, c;
    for (i = 0; i < str.length; i++) {
      c = str.codePointAt(i);
      if (c > 0xffff) i++; // skip low surrogate
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return bytes;
  }

  function dataCapacityCw(version) {
    var groups = BLOCKS_M[version][1], total = 0;
    groups.forEach(function (g) { total += g[0] * g[1]; });
    return total;
  }

  function buildDataCodewords(bytes, version) {
    var capacityBits = dataCapacityCw(version) * 8;
    var bits = [];
    function push(value, length) {
      for (var i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    }
    push(0x4, 4);                                   // byte mode indicator
    push(bytes.length, version >= 10 ? 16 : 8);     // character count
    bytes.forEach(function (b) { push(b, 8); });
    // Terminator and byte alignment
    var terminator = Math.min(4, capacityBits - bits.length);
    for (var i = 0; i < terminator; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    // Pad bytes
    var pads = [0xec, 0x11], p = 0;
    while (bits.length < capacityBits) { push(pads[p % 2], 8); p++; }
    var codewords = [];
    for (var j = 0; j < bits.length; j += 8) {
      var byte = 0;
      for (var k = 0; k < 8; k++) byte = (byte << 1) | bits[j + k];
      codewords.push(byte);
    }
    return codewords;
  }

  function interleave(dataCw, version) {
    var ecPerBlock = BLOCKS_M[version][0], groups = BLOCKS_M[version][1];
    var gen = rsGenerator(ecPerBlock);
    var blocks = [], offset = 0;
    groups.forEach(function (g) {
      for (var i = 0; i < g[0]; i++) {
        var block = dataCw.slice(offset, offset + g[1]);
        offset += g[1];
        blocks.push({ data: block, ec: rsRemainder(block, gen) });
      }
    });
    var out = [], maxLen = 0;
    blocks.forEach(function (b) { maxLen = Math.max(maxLen, b.data.length); });
    for (var i = 0; i < maxLen; i++)
      blocks.forEach(function (b) { if (i < b.data.length) out.push(b.data[i]); });
    for (var j = 0; j < ecPerBlock; j++)
      blocks.forEach(function (b) { out.push(b.ec[j]); });
    return out;
  }

  function formatBits(mask) {
    var data = mask; // EC level M indicator bits are 00
    var d = data << 10, g = 0x537;
    for (var i = 14; i >= 10; i--) if ((d >>> i) & 1) d ^= g << (i - 10);
    return ((data << 10) | d) ^ 0x5412;
  }
  function versionBits(version) {
    var d = version << 12, g = 0x1f25;
    for (var i = 17; i >= 12; i--) if ((d >>> i) & 1) d ^= g << (i - 12);
    return (version << 12) | d;
  }

  function makeMatrix(version) {
    var size = version * 4 + 17;
    var modules = [], reserved = [];
    for (var y = 0; y < size; y++) {
      modules.push(new Array(size).fill(false));
      reserved.push(new Array(size).fill(false));
    }
    function set(x, y, dark) {
      if (x >= 0 && x < size && y >= 0 && y < size) {
        modules[y][x] = !!dark; reserved[y][x] = true;
      }
    }
    // Finder patterns with separators
    function finderAt(left, top) {
      for (var dy = -1; dy <= 7; dy++) for (var dx = -1; dx <= 7; dx++) {
        var dark = (dx >= 0 && dx <= 6 && (dy === 0 || dy === 6)) ||
                   (dy >= 0 && dy <= 6 && (dx === 0 || dx === 6)) ||
                   (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4);
        set(left + dx, top + dy, dark);
      }
    }
    finderAt(0, 0); finderAt(size - 7, 0); finderAt(0, size - 7);
    // Timing patterns
    for (var i = 8; i < size - 8; i++) {
      set(i, 6, i % 2 === 0);
      set(6, i, i % 2 === 0);
    }
    // Alignment patterns
    var centers = ALIGN[version];
    centers.forEach(function (cy) {
      centers.forEach(function (cx) {
        var overlapsFinder =
          (cx <= 8 && cy <= 8) || (cx >= size - 9 && cy <= 8) || (cx <= 8 && cy >= size - 9);
        if (overlapsFinder) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      });
    });
    // Reserve format information areas (filled after mask choice)
    for (var f = 0; f < 9; f++) {
      if (f !== 6) { set(f, 8, false); set(8, f, false); }
    }
    for (var f2 = 0; f2 < 8; f2++) {
      set(size - 1 - f2, 8, false);
      set(8, size - 1 - f2, false);
    }
    set(8, size - 8, true); // dark module
    // Version information areas
    if (version >= 7) {
      for (var v = 0; v < 18; v++) {
        set(Math.floor(v / 3), size - 11 + (v % 3), false);
        set(size - 11 + (v % 3), Math.floor(v / 3), false);
      }
    }
    return { size: size, modules: modules, reserved: reserved, set: set };
  }

  function placeData(matrix, codewords, version) {
    var size = matrix.size, bits = [];
    codewords.forEach(function (cw) {
      for (var i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
    });
    for (var r = 0; r < REMAINDER_BITS[version]; r++) bits.push(0);
    var idx = 0, upward = true;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5; // skip timing column
      for (var vert = 0; vert < size; vert++) {
        var y = upward ? size - 1 - vert : vert;
        for (var dx = 0; dx < 2; dx++) {
          var x = right - dx;
          if (!matrix.reserved[y][x]) {
            matrix.modules[y][x] = idx < bits.length ? bits[idx] === 1 : false;
            idx++;
          }
        }
      }
      upward = !upward;
    }
  }

  function applyMask(matrix, mask) {
    var size = matrix.size;
    for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) {
      if (matrix.reserved[y][x]) continue;
      var flip = false;
      switch (mask) {
        case 0: flip = (x + y) % 2 === 0; break;
        case 1: flip = y % 2 === 0; break;
        case 2: flip = x % 3 === 0; break;
        case 3: flip = (x + y) % 3 === 0; break;
        case 4: flip = (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0; break;
        case 5: flip = ((x * y) % 2 + (x * y) % 3) === 0; break;
        case 6: flip = (((x * y) % 2 + (x * y) % 3) % 2) === 0; break;
        case 7: flip = (((x + y) % 2 + (x * y) % 3) % 2) === 0; break;
      }
      if (flip) matrix.modules[y][x] = !matrix.modules[y][x];
    }
  }

  function drawFormat(matrix, mask) {
    var size = matrix.size, bits = formatBits(mask);
    function bit(i) { return ((bits >>> i) & 1) === 1; }
    // First copy, around the top-left finder, most-significant bit first:
    // along row 8 from the left, then up column 8.
    var pos1 = [[0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
                [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]];
    pos1.forEach(function (p, i) { matrix.modules[p[1]][p[0]] = bit(14 - i); });
    // Second copy, split along the other two finders: the low 8 bits run
    // left-to-right on row 8 at the top-right, the high 7 bits run
    // bottom-to-top in column 8 at the bottom-left.
    for (var i = 0; i < 8; i++) matrix.modules[8][size - 8 + i] = bit(7 - i);
    for (var j = 0; j < 7; j++) matrix.modules[size - 1 - j][8] = bit(14 - j);
    matrix.modules[size - 8][8] = true; // dark module
  }

  function drawVersion(matrix, version) {
    if (version < 7) return;
    var size = matrix.size, bits = versionBits(version);
    for (var i = 0; i < 18; i++) {
      var dark = ((bits >>> i) & 1) === 1;
      matrix.modules[size - 11 + (i % 3)][Math.floor(i / 3)] = dark;
      matrix.modules[Math.floor(i / 3)][size - 11 + (i % 3)] = dark;
    }
  }

  // Penalty scoring (standard four rules) to pick the best mask.
  function penalty(modules, size) {
    var score = 0, x, y, color;
    // Rule 1: runs of 5+ same-colour modules in rows/columns
    function runPenalty(line) {
      var s = 0, len = 1;
      for (var k = 1; k <= line.length; k++) {
        if (k < line.length && line[k] === line[k - 1]) len++;
        else { if (len >= 5) s += 3 + (len - 5); len = 1; }
      }
      return s;
    }
    for (y = 0; y < size; y++) {
      score += runPenalty(modules[y]);
      var col = [];
      for (x = 0; x < size; x++) col.push(modules[x][y]);
      score += runPenalty(col);
    }
    // Rule 2: 2x2 blocks
    for (y = 0; y < size - 1; y++) for (x = 0; x < size - 1; x++) {
      color = modules[y][x];
      if (color === modules[y][x + 1] && color === modules[y + 1][x] &&
          color === modules[y + 1][x + 1]) score += 3;
    }
    // Rule 3: finder-like patterns with four-module light guard
    var patternA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    var patternB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    function patternPenalty(line) {
      var s = 0;
      for (var k = 0; k + 11 <= line.length; k++) {
        var matchA = true, matchB = true;
        for (var m = 0; m < 11; m++) {
          var v = line[k + m] ? 1 : 0;
          if (v !== patternA[m]) matchA = false;
          if (v !== patternB[m]) matchB = false;
        }
        if (matchA || matchB) s += 40;
      }
      return s;
    }
    for (y = 0; y < size; y++) {
      score += patternPenalty(modules[y]);
      var col2 = [];
      for (x = 0; x < size; x++) col2.push(modules[x][y]);
      score += patternPenalty(col2);
    }
    // Rule 4: balance of dark modules
    var dark = 0;
    for (y = 0; y < size; y++) for (x = 0; x < size; x++) if (modules[y][x]) dark++;
    var percent = dark * 100 / (size * size);
    var lower = Math.floor(percent / 5) * 5, upper = lower + 5;
    score += Math.min(Math.abs(lower - 50), Math.abs(upper - 50)) / 5 * 10;
    return score;
  }

  function encode(text) {
    var bytes = utf8Bytes(text);
    var version = 0;
    for (var v = 1; v <= 10; v++) {
      var neededBits = 4 + (v >= 10 ? 16 : 8) + bytes.length * 8;
      if (neededBits <= dataCapacityCw(v) * 8) { version = v; break; }
    }
    if (!version) return null;
    var codewords = interleave(buildDataCodewords(bytes, version), version);
    var best = null, bestScore = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      var matrix = makeMatrix(version);
      placeData(matrix, codewords, version);
      applyMask(matrix, mask);
      drawFormat(matrix, mask);
      drawVersion(matrix, version);
      var score = penalty(matrix.modules, matrix.size);
      if (score < bestScore) { bestScore = score; best = matrix; }
    }
    return { size: best.size, modules: best.modules, version: version };
  }

  var api = { encode: encode };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.TPQR = api;
})(typeof window !== "undefined" ? window : globalThis);
