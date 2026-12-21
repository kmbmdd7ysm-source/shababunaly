import './setup.js';
import { describe, expect, it } from './test-api.js';
import { parseRosterCsv, rosterToCsv } from '../src/data/customization.ts';
import { parseRosterFile, parseRosterXlsxBuffer } from '../src/utils/rosterSpreadsheet.ts';
import { createStoreZip } from '../src/utils/designExports.ts';

async function minimalRosterXlsx() {
  const files = [
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
    },
    {
      name: 'xl/workbook.xml',
      data: '<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Roster" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: '<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Player Name</t></is></c><c r="B1" t="inlineStr"><is><t>Jersey Name</t></is></c><c r="C1" t="inlineStr"><is><t>Number</t></is></c><c r="D1" t="inlineStr"><is><t>Jersey Size</t></is></c><c r="E1" t="inlineStr"><is><t>Shorts Size</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Seddig Etorki</t></is></c><c r="B2" t="inlineStr"><is><t>ETORKI</t></is></c><c r="C2"><v>20</v></c><c r="D2" t="inlineStr"><is><t>L</t></is></c><c r="E2" t="inlineStr"><is><t>L</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Smith, &quot;Sam&quot;</t></is></c><c r="B3" t="inlineStr"><is><t>S23</t></is></c><c r="C3"><v>7</v></c><c r="D3" t="inlineStr"><is><t>XL</t></is></c><c r="E3" t="inlineStr"><is><t>M</t></is></c></row></sheetData></worksheet>',
    },
  ];
  return new Uint8Array(await createStoreZip(files).arrayBuffer());
}

describe('roster spreadsheet import', () => {
  const player = {
    name: 'Smith, Sam',
    jerseyName: 'S23',
    number: '7',
    jerseySize: 'XL',
    shortsSize: 'M',
  };

  it('round-trips commas, escaped quotes and line breaks without shifting columns', () => {
    const second = { ...player, name: 'Lee, "Jo"\r\nKim', jerseyName: '"JO"', number: '8' };
    const rows = parseRosterCsv(rosterToCsv([player, second]));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject(player);
    expect(rows[1]).toMatchObject(second);
  });

  it('respects quoted delimiters in semicolon and headerless CSV', () => {
    const csv = '\uFEFFplayer;print name;#;shirt size;short size\r\n"Smith, Sam";S23;7;XL;M\r\n';
    expect(parseRosterCsv(csv)[0]).toMatchObject(player);
    expect(parseRosterCsv('"Smith, Sam",S23,7,XL,M')[0]).toMatchObject(player);
    expect(parseRosterCsv('"Player A; Jr.",7,XL')[0]).toMatchObject({
      name: 'Player A; Jr.',
      number: '7',
      jerseySize: 'XL',
      shortsSize: 'XL',
    });
  });

  it('rejects an unfinished quoted field instead of importing a partial roster', () => {
    expect(() => parseRosterCsv('Sam,7,XL\r\n"Lee, Jo,8,M')).toThrow('roster_csv_unclosed_quote');
  });

  it('imports XLSX rows without a third-party spreadsheet runtime', async () => {
    const rows = await parseRosterXlsxBuffer(await minimalRosterXlsx());
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ ...player, name: 'Smith, "Sam"' });
    expect(rows[0]).toMatchObject({
      name: 'Seddig Etorki',
      jerseyName: 'ETORKI',
      number: '20',
      jerseySize: 'L',
      shortsSize: 'L',
    });
  });

  it('imports CSV and rejects unsupported files', async () => {
    const csv = new File(['Player Name,Number,Jersey Size,Shorts Size\nOne,7,L,L'], 'roster.csv', {
      type: 'text/csv',
    });
    const rows = await parseRosterFile(csv);
    expect(rows[0]).toMatchObject({ name: 'One', number: '7', jerseySize: 'L', shortsSize: 'L' });
    const unsupported = new File(['bad'], 'roster.xls', { type: 'application/vnd.ms-excel' });
    let error = null;
    try {
      await parseRosterFile(unsupported);
    } catch (caught) {
      error = caught;
    }
    expect(error?.message).toBe('roster_file_type_unsupported');
  });
});
