import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { makeCellKey } from '../core/cell-map'
import { SpecEditor } from './SpecEditor'

describe('SpecEditor DOM contract (react-data-grid beta.64)', () => {
  it('renders grid, header resize handles, frozen row-number column, and range cell attributes expected by CSS and pointer handlers', () => {
    const data = new Map<string, string>([
      [makeCellKey(0, 0), 'ID'],
      [makeCellKey(1, 0), 'TC-001'],
    ])

    const html = renderToStaticMarkup(
      createElement(SpecEditor, {
        data,
        displayRowCount: 3,
        displayColCount: 2,
        colWidths: new Map(),
        rowHeights: new Map(),
      }),
    )

    // Root grid container and column/row counts (1 row-number col + 2 data cols; 1 header + 3 data rows)
    expect(html).toContain('role="grid"')
    expect(html).toContain('fill-grid')
    expect(html).toContain('aria-colcount="3"')
    expect(html).toContain('aria-rowcount="4"')

    // Header row and columnheader cells with resize handle matched by SpecEditor.css & renderHeaderCell click guard
    expect(html).toContain('role="row"')
    expect(html).toContain('role="columnheader"')
    expect(html).toContain('rdg-resize-handle')
    expect(html).toContain('spec-column-header-label')

    // Frozen start row-number column and data cells matched by SpecEditor.css & use-spec-editor-range.ts
    expect(html).toContain('rdg-cell-frozen-start')
    expect(html).toContain('role="gridcell"')
    expect(html).toContain('spec-range-cell')
    expect(html).toContain('data-spec-grid-row="0"')
    expect(html).toContain('data-spec-grid-col="0"')
    expect(html).toContain('data-measuring-cell-key="col:0"')
    expect(html).toContain('>A<')
    expect(html).toContain('>ID<')
    expect(html).toContain('>TC-001<')
  })
})
