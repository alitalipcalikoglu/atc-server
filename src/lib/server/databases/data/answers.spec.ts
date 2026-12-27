import { expect, it } from 'vitest';
import { readCsv, readXml } from './answers.js';

it('reads the CSV of psql: quotes, line ends, nulls and empty texts', () => {
	expect(readCsv('a,b,c\n1,@N,""\n"x\r\ny""z,","@N",\n', '@N')).toEqual({
		columns: ['a', 'b', 'c'],
		rows: [
			['1', null, ''],
			['x\r\ny"z,', '@N', '']
		]
	});
	expect(readCsv('', '@N')).toEqual({ columns: [], rows: [] });
	expect(readCsv('a\n', '@N')).toEqual({ columns: ['a'], rows: [] });
});

it('leaves out the last row of an answer that was cut', () => {
	expect(readCsv('a\n1\n2\n"3 is not wh', '@N', true).rows).toEqual([['1'], ['2']]);
});

it('reads the XML of the MySQL clients', () => {
	const xml = `<?xml version="1.0"?>

<resultset statement="select &lt;row&gt;" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <row>
	<field name="a&amp;b">&lt;x&gt;&amp;amp;&quot;
</field>
	<field name="c" xsi:nil="true" />
	<field name="d"></field>
  </row>
</resultset>
<resultset statement="select row_count()" xmlns:xsi="x">
</resultset>
`;
	expect(readXml(xml)).toEqual([
		{ columns: ['a&b', 'c', 'd'], rows: [['<x>&amp;"\n', null, '']] },
		{ columns: [], rows: [] }
	]);
	// cut in the middle of a row: that row is left out
	expect(readXml(xml.slice(0, xml.indexOf('</row>')))[0].rows).toEqual([]);
});
