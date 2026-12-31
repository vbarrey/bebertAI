import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_ATTACHMENT_SIZE,
  attachmentErrors,
  attachmentKind,
  availableDestinations,
  firstCompatibleModel,
  unreadableAttachments,
} from "./attachments";

const file = (name: string, type = "", size = 1) => ({ name, type, size });

describe("attachmentKind", () => {
  it("knows images and documents by type or extension", () => {
    assert.equal(attachmentKind(file("photo", "image/webp")), "image");
    assert.equal(attachmentKind(file("IMG.JPEG")), "image");
    assert.equal(attachmentKind(file("contrat.pdf", "application/pdf")), "document");
    assert.equal(attachmentKind(file("notes.docx")), "document");
    assert.equal(attachmentKind(file("scan.tiff", "image/tiff")), null);
    assert.equal(attachmentKind(file("sans-extension")), null);
  });
});

describe("attachmentErrors", () => {
  it("refuses an unknown format or a file too large without blocking the others", () => {
    const errors = attachmentErrors([file("scan.tiff"), file("a.png"), file("gros.pdf", "", MAX_ATTACHMENT_SIZE + 1)], 0);
    assert.match(errors[0]!, /^scan\.tiff : format non pris en charge/);
    assert.equal(errors[1], null);
    assert.match(errors[2]!, /^gros\.pdf : fichier trop volumineux/);
  });

  it("refuses the files past five, the refused ones not counted", () => {
    const errors = attachmentErrors([file("bad.exe"), file("a.png"), file("b.png"), file("c.png")], 3);
    assert.deepEqual(errors.map((error) => error === null), [false, true, true, false]);
    assert.match(errors[3]!, /5 fichiers au plus/);
  });
});

describe("availableDestinations", () => {
  it("offers the project only in a project", () => {
    assert.deepEqual(availableDestinations(false), ["conversation", "library"]);
    assert.deepEqual(availableDestinations(true), ["conversation", "project", "library"]);
  });
});

describe("unreadableAttachments", () => {
  const textOnly = { acceptsImages: false, acceptsDocuments: false };

  it("says what the model cannot read", () => {
    assert.equal(unreadableAttachments(textOnly, []), null);
    assert.equal(unreadableAttachments(textOnly, ["image"]), "ne lit pas les images");
    assert.equal(unreadableAttachments(textOnly, ["document"]), "ne lit pas les documents");
    assert.equal(unreadableAttachments(textOnly, ["image", "document"]), "ne lit ni les images ni les documents");
    assert.equal(unreadableAttachments({ acceptsImages: true, acceptsDocuments: false }, ["image"]), null);
  });
});

describe("firstCompatibleModel", () => {
  const providers = [
    { id: "p1", models: [{ name: "texte", acceptsImages: false, acceptsDocuments: false }, { name: "vue", acceptsImages: true, acceptsDocuments: false }] },
    { id: "p2", models: [{ name: "tout", acceptsImages: true, acceptsDocuments: true }] },
  ];

  it("takes the first model reading every attached kind", () => {
    assert.equal(firstCompatibleModel(providers, ["image"])?.model.name, "vue");
    assert.deepEqual(firstCompatibleModel(providers, ["image", "document"]), { providerId: "p2", model: providers[1].models[0] });
    assert.equal(firstCompatibleModel([providers[0]], ["document"]), null);
  });
});
