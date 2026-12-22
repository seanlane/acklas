import type { FormatBodyContext } from './claimText';
import { claimToken, xmlEscape } from './claimText';
import { zipStore } from './zipStore';

const pdfEscape = (s: string): string =>
	s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/** One-page Helvetica PDF with the claim token. */
export function pdfBody(ctx: FormatBodyContext): Uint8Array {
	const text = pdfEscape(claimToken(ctx));
	const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
	const objs = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
		`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
		'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
	];
	let body = '%PDF-1.1\n';
	const offsets = [0];
	for (let i = 0; i < objs.length; i++) {
		offsets.push(body.length);
		body += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
	}
	const xref = body.length;
	body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i < offsets.length; i++) {
		body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
	}
	body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return new TextEncoder().encode(body);
}

export function docxBody(ctx: FormatBodyContext): Uint8Array {
	const text = xmlEscape(claimToken(ctx));
	return zipStore([
		{
			name: '[Content_Types].xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
				'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
				'<Default Extension="xml" ContentType="application/xml"/>' +
				'<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
				'</Types>',
		},
		{
			name: '_rels/.rels',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
				'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
				'</Relationships>',
		},
		{
			name: 'word/document.xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
				`<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
		},
	]);
}

export function xlsxBody(ctx: FormatBodyContext): Uint8Array {
	const text = xmlEscape(claimToken(ctx));
	return zipStore([
		{
			name: '[Content_Types].xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
				'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
				'<Default Extension="xml" ContentType="application/xml"/>' +
				'<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
				'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
				'</Types>',
		},
		{
			name: '_rels/.rels',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
				'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
				'</Relationships>',
		},
		{
			name: 'xl/workbook.xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
				'<sheets><sheet name="claim" sheetId="1" r:id="rId1"/></sheets></workbook>',
		},
		{
			name: 'xl/_rels/workbook.xml.rels',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
				'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
				'</Relationships>',
		},
		{
			name: 'xl/worksheets/sheet1.xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
				`<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData>` +
				'</worksheet>',
		},
	]);
}

const PPTX_NS =
	'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
	'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
	'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const PPTX_EMPTY_TREE =
	'<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
	'<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
	'<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

/** Spec-complete theme: PowerPoint repairs packages whose fmtScheme lists are short. */
const PPTX_THEME =
	'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
	'<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="acklas">' +
	'<a:themeElements>' +
	'<a:clrScheme name="acklas">' +
	'<a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>' +
	'<a:dk2><a:srgbClr val="1F1F1F"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>' +
	'<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>' +
	'<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>' +
	'<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>' +
	'<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>' +
	'</a:clrScheme>' +
	'<a:fontScheme name="acklas">' +
	'<a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>' +
	'<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>' +
	'</a:fontScheme>' +
	'<a:fmtScheme name="acklas">' +
	'<a:fillStyleLst>' +
	'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
	'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
	'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
	'</a:fillStyleLst>' +
	'<a:lnStyleLst>' +
	'<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>' +
	'<a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>' +
	'<a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>' +
	'</a:lnStyleLst>' +
	'<a:effectStyleLst>' +
	'<a:effectStyle><a:effectLst/></a:effectStyle>' +
	'<a:effectStyle><a:effectLst/></a:effectStyle>' +
	'<a:effectStyle><a:effectLst/></a:effectStyle>' +
	'</a:effectStyleLst>' +
	'<a:bgFillStyleLst>' +
	'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
	'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
	'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
	'</a:bgFillStyleLst>' +
	'</a:fmtScheme></a:themeElements>' +
	'<a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';

export function pptxBody(ctx: FormatBodyContext): Uint8Array {
	const text = xmlEscape(claimToken(ctx));
	return zipStore([
		{
			name: '[Content_Types].xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
				'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
				'<Default Extension="xml" ContentType="application/xml"/>' +
				'<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
				'<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
				'<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>' +
				'<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>' +
				'<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
				'</Types>',
		},
		{
			name: '_rels/.rels',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
				'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
				'</Relationships>',
		},
		{
			name: 'ppt/presentation.xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				`<p:presentation ${PPTX_NS}>` +
				'<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
				'<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>' +
				'<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>' +
				'<p:notesSz cx="6858000" cy="9144000"/>' +
				'</p:presentation>',
		},
		{
			name: 'ppt/_rels/presentation.xml.rels',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
				'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>' +
				'<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>' +
				'</Relationships>',
		},
		{
			name: 'ppt/slides/slide1.xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				`<p:sld ${PPTX_NS}><p:cSld><p:spTree>` +
				PPTX_EMPTY_TREE +
				'<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
				'<p:spPr><a:xfrm><a:off x="457200" y="274638"/><a:ext cx="8229600" cy="1143000"/></a:xfrm>' +
				'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
				`<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody>` +
				'</p:sp></p:spTree></p:cSld>' +
				'<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>',
		},
		{
			name: 'ppt/slides/_rels/slide1.xml.rels',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
				'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
				'</Relationships>',
		},
		{
			name: 'ppt/slideLayouts/slideLayout1.xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				`<p:sldLayout ${PPTX_NS} type="title" preserve="1">` +
				'<p:cSld name="Title"><p:spTree>' +
				PPTX_EMPTY_TREE +
				'</p:spTree></p:cSld>' +
				'<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>',
		},
		{
			name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
				'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
				'</Relationships>',
		},
		{
			name: 'ppt/slideMasters/slideMaster1.xml',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				`<p:sldMaster ${PPTX_NS}><p:cSld><p:spTree>` +
				PPTX_EMPTY_TREE +
				'</p:spTree></p:cSld>' +
				'<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
				'<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
				'<p:txStyles>' +
				'<p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4400"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>' +
				'<p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900"><a:defRPr sz="3200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:bodyStyle>' +
				'<p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr>' +
				'<a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:otherStyle>' +
				'</p:txStyles></p:sldMaster>',
		},
		{
			name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
			data:
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
				'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
				'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
				'<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>' +
				'</Relationships>',
		},
		{ name: 'ppt/theme/theme1.xml', data: PPTX_THEME },
	]);
}
