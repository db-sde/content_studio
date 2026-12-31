// Writes in the team's content sheet: the blogs' rows (server/blogDocs/sheet.js), and nothing else there. The login has to
// be an Editor of the sheet for that. What only reads the sheet is in googleDrive.js.
import { config } from '../config.js';
import { callGoogle } from './googleDrive.js';

const scope = 'https://www.googleapis.com/auth/drive';
const sheetUrl = (id) => `${config.google.sheetsUrl}/spreadsheets/${encodeURIComponent(id)}`;

// One tab: { tabId, columnCount, rows }, each row a list of cells as Google gives them ({ formattedValue, hyperlink, chipRuns }), also
// the empty ones in between.
export async function readTab(id, title) {
  const params = new URLSearchParams({
    ranges: `'${title.replace(/'/g, '\'\'')}'`,
    fields: 'sheets(properties(sheetId,gridProperties(columnCount)),data(rowData(values(formattedValue,hyperlink,chipRuns))))'
  });
  const { sheets: [tab] } = await callGoogle(`${sheetUrl(id)}?${params}`, { scope });
  return { tabId: tab.properties.sheetId, columnCount: tab.properties.gridProperties.columnCount, rows: (tab.data?.[0]?.rowData || []).map(row => row.values || []) };
}

// Does all of `requests` (developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request), or none of
// them. Never sent twice: a row could be added twice.
export const changeSheet = (id, requests) =>
  callGoogle(`${sheetUrl(id)}:batchUpdate`, { scope, method: 'POST', type: 'application/json; charset=UTF-8', body: JSON.stringify({ requests }), once: true });
