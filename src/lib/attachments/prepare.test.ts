import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { crc32 } from "node:zlib";
import JSZip from "jszip";

import { ATTACHMENT_ERRORS, prepareAttachment } from "./prepare";

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

/** A PNG header announcing width × height, without its pixels: nothing large is ever made. */
function pngHeader(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", Buffer.alloc(0)), chunk("IEND", Buffer.alloc(0))]);
}

describe("attachment decompression bombs", () => {
  it("refuses an image of more than 50 million pixels before decoding it", async () => {
    assert.deepEqual(await prepareAttachment("bombe.png", pngHeader(8000, 8000)), { error: ATTACHMENT_ERRORS.pixels });
  });

  it("refuses a DOCX of more than 50 MB once unzipped, before mammoth", async () => {
    const zip = new JSZip();
    // 60 MB of one letter: a few dozen KB compressed.
    zip.file("word/document.xml", Buffer.alloc(60 * 1024 * 1024, 0x61));
    const docx = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    assert.ok(docx.length < 1024 * 1024);
    assert.deepEqual(await prepareAttachment("bombe.docx", docx), { error: ATTACHMENT_ERRORS.unzipped });

    // The same with its sizes rewritten to 1 000 bytes: counted as unzipped, not as declared.
    const lying = Buffer.from(docx);
    for (const [signature, offset] of [[0x04034b50, 22], [0x02014b50, 24]] as const) {
      for (let at = lying.indexOf(Buffer.from([0x50, 0x4b])); at >= 0; at = lying.indexOf(Buffer.from([0x50, 0x4b]), at + 1)) {
        if (at + offset + 4 <= lying.length && lying.readUInt32LE(at) === signature && lying.readUInt32LE(at + offset) > 1000) {
          lying.writeUInt32LE(1000, at + offset);
        }
      }
    }
    assert.ok(!lying.equals(docx));
    assert.deepEqual(await prepareAttachment("menteur.docx", lying), { error: ATTACHMENT_ERRORS.unzipped });
  });
});
