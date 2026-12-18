import JSZip from 'jszip';

/** Static OOXML protocol fixture, independent of the production Python generator. */
export function presentationFixture(): JSZip {
  const zip = new JSZip();
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const relationships = (items: Array<[string, string, string]>) =>
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    items
      .map(
        ([id, type, target]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`,
      )
      .join('') +
    '</Relationships>';
  const types = new Map([
    ['ppt/presentation.xml', 'presentationml.presentation.main'],
    ['ppt/slides/slide1.xml', 'presentationml.slide'],
    ['ppt/slides/slide2.xml', 'presentationml.slide'],
    ['ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster'],
    ['ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout'],
    ['ppt/theme/theme1.xml', 'theme'],
  ]);
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      [...types]
        .map(
          ([part, kind]) =>
            `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`,
        )
        .join('') +
      '</Types>',
  );
  zip.file('_rels/.rels', relationships([['document', 'officeDocument', 'ppt/presentation.xml']]));
  zip.file(
    'ppt/presentation.xml',
    `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="master"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="slide2"/><p:sldId id="257" r:id="slide1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    relationships([
      ['master', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ['slide1', 'slide', 'slides/slide1.xml'],
      ['slide2', 'slide', 'slides/slide2.xml'],
      ['theme', 'theme', 'theme/theme1.xml'],
    ]),
  );
  for (const [index, text] of [
    [1, '范围与证据'],
    [2, '武汉结构化汇报'],
  ] as const) {
    zip.file(
      `ppt/slides/slide${index}.xml`,
      `<p:sld xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    );
    zip.file(
      `ppt/slides/_rels/slide${index}.xml.rels`,
      relationships([['layout', 'slideLayout', '../slideLayouts/slideLayout1.xml']]),
    );
  }
  zip.file(
    'ppt/slideMasters/slideMaster1.xml',
    `<p:sldMaster xmlns:p="${P}"><p:cSld><p:spTree/></p:cSld></p:sldMaster>`,
  );
  zip.file(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    relationships([
      ['layout', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['theme', 'theme', '../theme/theme1.xml'],
    ]),
  );
  zip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<p:sldLayout xmlns:p="${P}" type="blank"><p:cSld><p:spTree/></p:cSld></p:sldLayout>`,
  );
  zip.file(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    relationships([['master', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
  );
  zip.file(
    'ppt/theme/theme1.xml',
    `<a:theme xmlns:a="${A}" name="Fixture"><a:themeElements/></a:theme>`,
  );
  return zip;
}
