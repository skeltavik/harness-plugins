import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { strToU8, zipSync } from "fflate";
import { Workbook } from "../view.tsx";
import { Viewer } from "../web.tsx";
import { letter, maxBytes, openBook, SizeLimit } from "../workbook.ts";

function checkTheme() {
	const table = document.querySelector("table")!;
	const head = table.querySelector("thead th")!;
	const probe = document.createElement("span");
	probe.style.backgroundColor = "var(--semantic-color-background-canvas)";
	head.append(probe);
	try {
		const canvas = getComputedStyle(probe).backgroundColor;
		assert.notEqual(canvas, "rgba(0, 0, 0, 0)");
		assert.equal(getComputedStyle(head).backgroundColor, canvas);
		assert.notEqual(getComputedStyle(head).color, canvas);
		assert.ok(document.querySelector("[role=tablist]"));
	} finally {
		probe.remove();
	}
}
function sample() {
	return zipSync({
		"xl/workbook.xml": strToU8(
			'<workbook xmlns:r="rel"><sheets><sheet name="Numbers" r:id="test"/><sheet name="Empty" r:id="two"/><sheet name="Hidden" state="hidden" r:id="three"/></sheets></workbook>',
		),
		"xl/_rels/workbook.xml.rels": strToU8(
			'<Relationships><Relationship Id="test" Target="/xl/worksheets/other.xml"/><Relationship Id="two" Target="worksheets/two.xml"/><Relationship Id="three" Target="worksheets/three.xml"/></Relationships>',
		),
		"xl/sharedStrings.xml": strToU8("<sst><si><r><t>App</t></r><r><t>le</t></r></si></sst>"),
		"xl/styles.xml": strToU8(
			'<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/></cellXfs></styleSheet>',
		),
		"xl/worksheets/other.xml": strToU8(`<worksheet><sheetData>
 <row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Count</t></is></c></row>
 <row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2"><f>5*2</f><v>10</v></c><c r="AA2" s="1"><v>45292</v></c></row>
 <row r="5"><c r="A5" t="str"><v>Pear</v></c><c r="B5"><v>2</v></c><c r="AA5" s="2"><v>0.125</v></c><c r="AZ5"><f>1+2</f></c></row>
 <row r="6" hidden="1"><c r="A6"><v>11</v></c></row>
 </sheetData><autoFilter ref="A1:B5"/></worksheet>`),
		"xl/worksheets/two.xml": strToU8("<worksheet><sheetData/></worksheet>"),
	});
}
it("reads real file bytes via Viewer, preserves coordinates, cached formulas, numbers and dates", async () => {
	const page = await componentPage({ language: "en", colorScheme: "light" });
	const bytes = sample(),
		book = await openBook(bytes);
	assert.deepEqual(book.names, ["Numbers", "Empty"]);
	const sheet = book.read(0, "en-US");
	assert.deepEqual(sheet.columns, [1, 2, 27, 52]);
	assert.equal(letter(52), "AZ");
	assert.equal(sheet.rows[1].cells.get(27)?.text, "1/1/24");
	assert.equal(sheet.rows[2].cells.get(27)?.text, "12.50%");
	assert.equal(sheet.rows[2].cells.get(52)?.text, "=1+2");
	assert.equal(sheet.rows.length, 3);
	const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
	let status = "loading";
	try {
		page.render(
			<Viewer
				file={{
					name: "test.xlsx",
					path: "/test.xlsx",
					size: bytes.length,
					text: async () => undefined,
					page: async () => "",
					url: async (lasts) => {
						assert.equal(lasts, "once");
						return url;
					},
				}}
				onStatus={(s) => {
					status = s.kind;
				}}
			/>,
		);
		await waitFor(() => assert.equal(status, "shown"));
		await page.user.click((await page.screen.findByText("10")).closest("button")!);
		await page.screen.findByText("=5*2");
		await page.screen.findByText("B2");
		checkTheme();
		await page.user.click(page.screen.getByText("Count").closest("button")!);
		assert.equal(document.querySelector("tbody tr th")?.textContent, "5");
		await page.user.type(page.screen.getByRole("searchbox"), "apple");
		assert.equal(document.querySelectorAll("tbody tr").length, 1);
		await page.screen.findByText("Apple");
		await page.user.click(page.screen.getByRole("tab", { name: "Empty" }));
		await page.screen.findByText("This sheet has no visible data.");
	} finally {
		URL.revokeObjectURL(url);
	}
});
it("Dutch, compact viewport, page navigation and a column-specific search", async () => {
	const page = await componentPage({
		language: "nl-BE",
		colorScheme: "dark",
		viewport: { width: 360, height: 720, phone: true },
		expectErrors: "pi.things has no Dutch translation of notGiven on Pi Roam 1.12",
	});
	const base = await openBook(sample());
	const sheet = base.read(0, "nl-BE");
	sheet.rows.push(
		...Array.from({ length: 104 }, (_, i) => ({
			id: i + 8,
			cells: new Map([[1, { text: `Item ${i}` }]]),
		})),
	);
	page.render(
		<div style={{ width: 350, height: 510 }} data-files-shown="bram.xlsx.workbook">
			<Workbook book={{ names: base.names, read: () => sheet }} />
		</div>,
	);
	await page.user.click(await page.screen.findByLabelText("Volgende pagina"));
	assert.equal(document.querySelectorAll("tbody tr").length, 6);
	await page.user.click(page.screen.getByLabelText("Zoek in kolom"));
	await page.user.click(await page.screen.findByText("B · Count"));
	await page.user.type(page.screen.getByRole("searchbox"), "Pear");
	await page.screen.findByText("Geen overeenkomende rijen.");
	await page.user.click(page.screen.getByLabelText("Herstel"));
	const cell = page.screen.getByText("Pear").closest("button")!;
	assert.ok(cell.clientWidth >= 70);
	checkTheme();
	const root = document.querySelector("[data-files-shown]")!;
	assert.ok(root.scrollWidth <= root.clientWidth + 1);
	assert.ok(root.scrollHeight <= root.clientHeight + 1);
	for (const error of page.errors)
		assert.deepEqual(error, {
			kind: "fallback",
			namespace: "pi.things",
			locale: "nl",
			key: "notGiven",
			used: undefined,
		});
});
it("rejects invalid archives and oversized inputs", async () => {
	await componentPage({});
	await assert.rejects(() => openBook(new Uint8Array(4)));
	await assert.rejects(() => openBook(new Uint8Array(maxBytes + 1)), SizeLimit);
});
