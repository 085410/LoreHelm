import path from 'node:path';
import { load } from 'cheerio';
import type JSZip from 'jszip';

const local = (name: string) => name.split(':').pop();
const mainType =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';
const slideType = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';

/** Offline PresentationML admission and slide order; no Office content is executed. */
export async function validatePresentationArchive(zip: JSZip): Promise<string[]> {
  const types = new Map<string, string>();
  const links = new Map<string, Map<string, { target: string; type: string }>>();
  for (const [name, entry] of Object.entries(zip.files)) {
    if (
      /\.svg$/i.test(name) ||
      /vbaProject|(?:^|\/)(?:activeX|embeddings|externalLinks|customUI|macros)(?:\/|\.)/i.test(name)
    )
      throw new Error('PPTX_ACTIVE_CONTENT_REJECTED');
    if (entry.dir || !/\.(?:xml|rels)$/i.test(name)) continue;
    let xml: string;
    try {
      xml = new TextDecoder('utf-8', { fatal: true }).decode(await entry.async('nodebuffer'));
    } catch {
      throw new Error('INVALID_PPTX_XML');
    }
    if (/\x00|<!\s*(?:DOCTYPE|ENTITY)/i.test(xml)) throw new Error('PPTX_ACTIVE_CONTENT_REJECTED');
    const $ = load(xml, { xmlMode: true });
    const relations = new Map<string, { target: string; type: string }>();
    for (const element of $('*').toArray()) {
      if (element.type !== 'tag') continue;
      const tag = local(element.name);
      const node = $(element);
      if (
        /macroEnabled|vbaProject|activeX|oleObject|audio|video/i.test(
          node.attr('ContentType') || '',
        ) ||
        (tag === 'Relationship' &&
          /vbaProject|oleObject|activeX|externalLink|attachedTemplate|customUI|\/control|audio|video/i.test(
            node.attr('Type') || '',
          ))
      )
        throw new Error('PPTX_ACTIVE_CONTENT_REJECTED');
      if (
        ['oleObj', 'control', 'videoFile', 'audioFile', 'contentPart'].includes(tag || '') ||
        node.attr('action')
      )
        throw new Error('PPTX_ACTIVE_CONTENT_REJECTED');
      if (tag === 'Override' && name === '[Content_Types].xml') {
        const part = node.attr('PartName') || '';
        const type = node.attr('ContentType') || '';
        if (
          !part.startsWith('/') ||
          types.has(part) ||
          /macroEnabled|vbaProject|activeX|oleObject/i.test(type)
        )
          throw new Error('INVALID_PPTX_CONTENT_TYPE');
        types.set(part, type);
      }
      if (tag !== 'Relationship' || !name.endsWith('.rels')) continue;
      const id = node.attr('Id') || '';
      let target: string;
      try {
        target = decodeURIComponent(node.attr('Target') || '');
      } catch {
        throw new Error('INVALID_PPTX_RELATIONSHIP');
      }
      const owner =
        name === '_rels/.rels' ? '' : name.replace(/_rels\//, '').replace(/\.rels$/, '');
      const targetPart = path.posix.normalize(
        target.startsWith('/')
          ? target.slice(1)
          : path.posix.join(path.posix.dirname(owner), target),
      );
      if (
        !id ||
        relations.has(id) ||
        !target ||
        /[\\:\x00-\x1f#?]/.test(target) ||
        target.startsWith('//') ||
        targetPart.startsWith('../') ||
        /^external$/i.test(node.attr('TargetMode') || '') ||
        !zip.file(targetPart)
      )
        throw new Error('INVALID_PPTX_RELATIONSHIP');
      relations.set(id, { target: targetPart, type: node.attr('Type') || '' });
    }
    if (name.endsWith('.rels')) links.set(name, relations);
  }
  if (
    types.get('/ppt/presentation.xml') !== mainType ||
    !zip.file('ppt/presentation.xml') ||
    !zip.file('ppt/_rels/presentation.xml.rels')
  )
    throw new Error('INVALID_PPTX');
  for (const kind of ['slideMaster', 'slideLayout', 'theme']) {
    const suffix =
      kind === 'theme' ? 'officedocument.theme+xml' : 'presentationml.' + kind + '+xml';
    if (
      ![...types].some(
        ([part, contentType]) => contentType.endsWith(suffix) && zip.file(part.slice(1)),
      )
    )
      throw new Error('INVALID_PPTX');
  }
  if (
    ![...(links.get('_rels/.rels')?.values() || [])].some(
      (link) => link.target === 'ppt/presentation.xml' && link.type.endsWith('/officeDocument'),
    )
  )
    throw new Error('INVALID_PPTX');
  const presentation = load(await zip.file('ppt/presentation.xml')!.async('string'), {
    xmlMode: true,
  });
  const relationship = links.get('ppt/_rels/presentation.xml.rels')!;
  const slides: string[] = [];
  const ids = new Set<string>();
  for (const element of presentation('*').toArray()) {
    if (element.type !== 'tag' || local(element.name) !== 'sldId') continue;
    const slide = presentation(element);
    const link = relationship.get(slide.attr('r:id') || '');
    const id = slide.attr('id') || '';
    if (
      !id ||
      ids.has(id) ||
      !link?.type.endsWith('/slide') ||
      types.get('/' + link.target) !== slideType ||
      slides.includes(link.target)
    )
      throw new Error('INVALID_PPTX_SLIDE');
    ids.add(id);
    slides.push(link.target);
  }
  if (!slides.length || slides.length > 100) throw new Error('INVALID_PPTX_SLIDE');
  for (const slide of slides) {
    const content = load(await zip.file(slide)!.async('string'), { xmlMode: true });
    if (
      !content('*')
        .toArray()
        .some((element) => element.type === 'tag' && local(element.name) === 'spTree')
    )
      throw new Error('INVALID_PPTX_SLIDE');
  }
  return slides;
}

export async function presentationTextPreview(zip: JSZip): Promise<string> {
  const slides = await validatePresentationArchive(zip);
  const pages: string[] = [];
  let length = 0;
  for (const [index, name] of slides.entries()) {
    const $ = load(await zip.file(name)!.async('string'), { xmlMode: true });
    const text = $('*')
      .toArray()
      .filter((element) => element.type === 'tag' && local(element.name) === 't')
      .map((element) => $(element).text())
      .join('\n');
    const page = `Slide ${index + 1}\n${text}`;
    pages.push(page);
    length += page.length;
    if (length >= 100000) break;
  }
  return pages.join('\n\n').slice(0, 100000);
}
