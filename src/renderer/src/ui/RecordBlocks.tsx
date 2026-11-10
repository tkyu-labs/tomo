// A kept record's content (fields, tables, text) as read from the school's system; placeholders shown as real values.
// Used in Memory → Saved from school systems and as a quick topic's status card.
import type { RecordBlock } from '@shared/records'
import { unmask } from '@shared/privacy/masker'

export function RecordBlocks({ blocks, values }: { blocks: RecordBlock[]; values: Record<string, string> }) {
  return (
    <>
      {blocks.map((b, i) =>
        b.type === 'fields' ? (
          <dl className="record-fields" key={i}>{b.items.map(([k, v], j) => <div key={j}><dt>{unmask(k, values)}</dt><dd>{unmask(v, values)}</dd></div>)}</dl>
        ) : b.type === 'table' ? (
          <div className="record-block" key={i}>
            {b.title && <h4>{unmask(b.title, values)}</h4>}
            <table className="record-table">
              <thead><tr>{b.columns.map((h, j) => <th key={j}>{unmask(h, values)}</th>)}</tr></thead>
              <tbody>{b.rows.map((row, j) => <tr key={j}>{row.map((v, k) => <td key={k}>{unmask(v, values)}</td>)}</tr>)}</tbody>
            </table>
          </div>
        ) : (
          <p className="record-text" key={i}>{unmask(b.text, values)}</p>
        ),
      )}
    </>
  )
}
