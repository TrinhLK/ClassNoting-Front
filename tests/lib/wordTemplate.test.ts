import { expect, it } from "vitest";
import JSZip from "jszip";
import {fillWordTemplate,wordTemplateSlots,selectWordForm,wordTemplateForms} from "@/app/lib/docx/wordTemplate";
import {validWordSlots,validateWordEdits,wordFillPrompt} from "@/app/lib/docx/wordFillPrompt";
const wrap=(body:string)=>`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:left="1418"/></w:sectPr></w:body></w:document>`;
const paragraph='<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:sz w:val="28"/></w:rPr><w:t>Học viên </w:t></w:r><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>Nguyễn </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Văn An</w:t></w:r><w:r><w:t>, đã trình bày.</w:t></w:r></w:p>';
const sourceNumbering='<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="3"/></w:num></w:numbering>';
async function word(body=paragraph) {
 const z=new JSZip();z.file('word/document.xml',wrap(body));z.file('word/styles.xml','source styles');z.file('word/numbering.xml',sourceNumbering);z.file('word/header1.xml','source header');z.file('word/media/a.png',new Uint8Array([1,2,3]));z.file('[Content_Types].xml','source types');
 return new Blob([await z.generateAsync({type:'arraybuffer'})]);
}
it('patches a name split across styled runs without reconstructing other package parts or formatting',async()=>{
 const file=await word(),output=await fillWordTemplate(file,[{id:'p0',find:'Nguyễn Văn An',text:'Lê Văn Bình'}]);
 const before=await JSZip.loadAsync(await file.arrayBuffer()),after=await JSZip.loadAsync(await output.arrayBuffer());
 expect(Object.keys(after.files)).toEqual(Object.keys(before.files));
 for(const name of Object.keys(before.files).filter(n=>!before.files[n].dir && n!=='word/document.xml')) expect(await after.file(name)!.async('uint8array')).toEqual(await before.file(name)!.async('uint8array'));
 const xml=await after.file('word/document.xml')!.async('string');
 expect(xml).toContain('<w:b/><w:i/>');expect(xml).toContain('<w:sz w:val="28"/>');expect(xml).toContain('<w:pgMar w:left="1418"/>');
 expect((await wordTemplateSlots(output))[0].text).toBe('Học viên Lê Văn Bình, đã trình bày.');
 expect(xml).not.toContain('Nguyễn');
});
it('fills ruled blank paragraphs with separate Word paragraphs without leaving a wrapping leader tab',async()=>{
 const output=await fillWordTemplate(await word('<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9000"/></w:tabs></w:pPr><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:tab/></w:r></w:p>'),[{id:'p0',find:'',text:'#### Câu hỏi<br>**Trả lời** & kết luận'}]);
 const z=await JSZip.loadAsync(await output.arrayBuffer());const xml=await z.file('word/document.xml')!.async('string');
 expect(xml.match(/<w:p>/g)).toHaveLength(2);expect(xml).toContain('<w:b/><w:bCs/>');expect(xml).toContain('Trả lời</w:t>');expect(xml).toContain(' &amp; kết luận');expect(xml).not.toMatch(/####|\*\*|&lt;br|cn:p/);
 expect(xml).not.toContain('<w:tab/>');
 expect(xml).toContain('w:leader="dot"');
});
it('applies two replacements right to left without matching newly inserted content',async()=>{
 const file=await word('<w:p><w:r><w:t>An và Bình</w:t></w:r></w:p>');
 const filled=await fillWordTemplate(file,[{id:'p0',find:'An',text:'Bình'},{id:'p0',find:'Bình',text:'Chi'}]);
 expect((await wordTemplateSlots(filled))[0].text).toBe('Bình và Chi');
});
it('rejects invalid, overlapping, missing or ambiguous locations without downloading a broken template',async()=>{
 const file=await word('<w:p><w:r><w:t>Lan Lan</w:t></w:r></w:p>');
 for(const edits of [[{id:'p4',find:'Lan',text:'An'}],[{id:'p0',find:'Lan',text:'An'}],[{id:'p0',find:'missing',text:'An'}],[{id:'p0',find:'',text:'An'}],[{id:'p0',find:'Lan Lan',text:'An'},{id:'p0',find:'Lan Lan',text:'Chi'}]]) await expect(fillWordTemplate(file,edits)).rejects.toThrow();
});
it('excludes fields and drawings from AI-editable paragraphs',async()=>{
 const file=await word('<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:t>1</w:t></w:r></w:p>'+paragraph);
 expect((await wordTemplateSlots(file)).map(s=>s.id)).toEqual(['p1']);
 await expect(fillWordTemplate(file,[{id:'p0',find:'1',text:'2'}])).rejects.toThrow();
});
it('detects repeated forms and selects one while retaining its tables, typography and page geometry',async()=>{
 const header='<w:tbl><w:tr><w:tc><w:p><w:r><w:t>ĐẠI HỌC QUỐC GIA HÀ NỘI TRƯỜNG ĐẠI HỌC CÔNG NGHỆ CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
 const body=header+paragraph+'<w:p><w:r><w:t>Hồ sơ A</w:t></w:r></w:p>';
 const file=await word(body+body.replace('Hồ sơ A','Hồ sơ B'));
 expect(await wordTemplateForms(file)).toHaveLength(2);
 const chosen=await selectWordForm(file,1);
 const z=await JSZip.loadAsync(await chosen.arrayBuffer()),xml=await z.file('word/document.xml')!.async('string');
 expect(xml).toContain('Hồ sơ B');expect(xml).not.toContain('Hồ sơ A');expect(xml.match(/<w:tbl>/g)).toHaveLength(1);expect(xml).toContain('w:left="1418"');
});
it('validates model edits against exact paragraph IDs, source text and context limits',()=>{
 const slots=[{id:'p0',text:'Tôi là Lan'}];
 expect(validWordSlots(slots)).toBe(true);expect(validWordSlots([...slots,...slots])).toBe(false);
 expect(()=>validateWordEdits([{id:'p9',find:'Lan',text:'An'}],slots)).toThrow();
 expect(()=>validateWordEdits([{id:'p0',find:'Hương',text:'An'}],slots)).toThrow();
 expect(wordFillPrompt('Biên bản mới',slots)).toContain('căn đều hai bên');
});
it('consumes surplus ruled blanks only in filled zones, keeping unfilled zones and signature whitespace',async()=>{
 const rule='<w:p><w:pPr><w:tabs><w:tab w:leader="dot" w:pos="9000"/></w:tabs></w:pPr><w:r><w:tab/></w:r></w:p>';
 const file=await word(rule+rule+rule+'<w:p><w:r><w:t>Kết luận</w:t></w:r></w:p>'+rule+'<w:p/>');
 const output=await fillWordTemplate(file,[{id:'p0',find:'',text:'Nội dung hỏi đáp'}]);
 const slots=await wordTemplateSlots(output);
 expect(slots.map(s=>s.text)).toEqual(['Nội dung hỏi đáp','Kết luận','','']);
});
it('never consumes the only paragraph of another table cell',async()=>{
 const rule='<w:p><w:pPr><w:tabs><w:tab w:leader="dot" w:pos="9000"/></w:tabs></w:pPr><w:r><w:tab/></w:r></w:p>';
 const file=await word(`<w:tbl><w:tr><w:tc>${rule}</w:tc><w:tc>${rule}</w:tc></w:tr></w:tbl>`);
 const output=await fillWordTemplate(file,[{id:'p0',find:'',text:'Trả lời'}]);
 const z=await JSZip.loadAsync(await output.arrayBuffer());
 const xml=await z.file('word/document.xml')!.async('string');
 expect(xml.match(/<w:p>/g)).toHaveLength(2);
});
it('turns multi-line filled content into justified paragraphs with real bullets, bold and italic',async()=>{
 const file=await word('<w:p w14:paraId="1"><w:pPr><w:jc w:val="left"/><w:rPr><w:lang w:val="en-US"/></w:rPr></w:pPr><w:r><w:rPr><w:sz w:val="26"/></w:rPr><w:t>(Nội dung)</w:t></w:r></w:p>');
 const output=await fillWordTemplate(file,[{id:'p0',find:'(Nội dung)',text:'**1. Tóm tắt:**\n- **Bối cảnh:** SME *rất* bận\n\n- Ý 5*3 thứ hai',literal:true}]);
 const xml=await (await JSZip.loadAsync(await output.arrayBuffer())).file('word/document.xml')!.async('string');
 const paragraphs=xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g)!;
 expect(paragraphs).toHaveLength(3);
 expect(paragraphs[0]).toContain('w14:paraId="1"');
 expect(xml).not.toMatch(/\*\*|cn:p|<w:br\/>|>- /);
 for(const p of paragraphs) {expect(p).toContain('<w:jc w:val="both"/>');expect(p).toMatch(/<w:spacing [^>]*w:after="(60|120)"/);expect(p.indexOf('<w:spacing')).toBeLessThan(p.indexOf('<w:jc'));expect(p.indexOf('<w:jc')).toBeLessThan(p.indexOf('<w:rPr>'));}
 expect(paragraphs[0]).toContain('<w:rPr><w:b/><w:bCs/><w:sz w:val="26"/></w:rPr><w:t xml:space="preserve">1. Tóm tắt:</w:t>');
 expect(paragraphs[1]).toMatch(/<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="\d+"\/><\/w:numPr>/);
 expect(paragraphs[1]).not.toContain('<w:ind');expect(xml).not.toContain('•');
 expect(paragraphs[1]).toContain('<w:i/><w:iCs/><w:sz w:val="26"/></w:rPr><w:t xml:space="preserve">rất</w:t>');
 expect(paragraphs[2]).toContain('Ý 5*3 thứ hai');
 expect((await wordTemplateSlots(output)).map(s=>s.text)).toEqual(['1. Tóm tắt:','Bối cảnh: SME rất bận','Ý 5*3 thứ hai']);
});
it('keeps short single-line replacements in place without changing paragraph layout',async()=>{
 const output=await fillWordTemplate(await word(),[{id:'p0',find:'Nguyễn Văn An',text:'Lê Văn Bình',literal:true}]);
 const xml=await (await JSZip.loadAsync(await output.arrayBuffer())).file('word/document.xml')!.async('string');
 expect(xml).not.toContain('<w:spacing');expect(xml.match(/<w:p>/g)).toHaveLength(1);
});
it('adds a real multi-level Word bullet list and nests ideas under a bold label',async()=>{
 const file=await word('<w:p><w:r><w:t>(Nhận xét)</w:t></w:r></w:p>');
 const text='2. Ý kiến:\n- **TS. A (Phản biện):**\n- Ý một\n  - Ý con\n- Ý hai\n- **PGS. B (Chủ tịch):**\n- Ý ba\n- **Người hướng dẫn:** ý riêng\n- Ý bốn';
 const output=await fillWordTemplate(file,[{id:'p0',find:'(Nhận xét)',text,literal:true}]);
 const z=await JSZip.loadAsync(await output.arrayBuffer());
 const xml=await z.file('word/document.xml')!.async('string');
 expect([...xml.matchAll(/<w:ilvl w:val="(\d)"\/>/g)].map(m=>m[1])).toEqual(['0','1','2','1','0','1','0','0']);
 const numId=/<w:numId w:val="(\d+)"\/>/.exec(xml)![1];
 const numbering=await z.file('word/numbering.xml')!.async('string');
 expect(numbering).toContain('<w:num w:numId="7"><w:abstractNumId w:val="3"/></w:num>');expect(numbering.lastIndexOf('<w:abstractNum ')).toBeLessThan(numbering.indexOf('<w:num '));expect(Number(numId)).toBeGreaterThan(7);
 expect(numbering).toMatch(new RegExp(`<w:num w:numId="${numId}"><w:abstractNumId w:val="\\d+"/></w:num>`));
 expect(numbering).toContain('<w:numFmt w:val="bullet"/>');
});
it('creates numbering.xml with its relationship and content type when the template has none',async()=>{
 const z0=new JSZip();z0.file('word/document.xml',wrap('<w:p><w:r><w:t>X</w:t></w:r></w:p>'));
 z0.file('word/_rels/document.xml.rels','<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="styles.xml"/></Relationships>');
 z0.file('[Content_Types].xml','<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
 const output=await fillWordTemplate(new Blob([await z0.generateAsync({type:'arraybuffer'})]),[{id:'p0',find:'X',text:'- a\n- b',literal:true}]);
 const z=await JSZip.loadAsync(await output.arrayBuffer());
 expect(await z.file('word/_rels/document.xml.rels')!.async('string')).toContain('Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"');
 expect(await z.file('[Content_Types].xml')!.async('string')).toContain('PartName="/word/numbering.xml"');
 const numbering=await z.file('word/numbering.xml')!.async('string');
 expect(new DOMParser().parseFromString(numbering,'application/xml').getElementsByTagName('parsererror')).toHaveLength(0);
 expect(numbering.indexOf('<w:abstractNum ')).toBeLessThan(numbering.indexOf('<w:num '));
});
it('names a speaker once, without brackets, across a run of bullets',async()=>{
 const {normalizeFilledText}=await import('@/app/lib/docx/wordRichText');
 const text='  - [Hoàng Văn Trường]: Giới thiệu bài toán.\n  - [Hoàng Văn Trường]: mục tiêu 3.000 tin/giây.\n  - [Hoàng Văn Trường]: Kiến trúc Kafka.\n- **[Nguyễn Đức Anh] (Cán bộ phản biện 1):**\n  - Báo cáo lạm dụng AI.\n- Mục tiêu: A\n- Kiến trúc: B\nHọ tên: [Họ tên] và tài liệu [1]: x';
 expect(normalizeFilledText(text)).toBe('  - Hoàng Văn Trường: Giới thiệu bài toán.\n  - Mục tiêu 3.000 tin/giây.\n  - Kiến trúc Kafka.\n- **Nguyễn Đức Anh (Cán bộ phản biện 1):**\n  - Báo cáo lạm dụng AI.\n- Mục tiêu: A\n- Kiến trúc: B\nHọ tên: [Họ tên] và tài liệu [1]: x');
});
