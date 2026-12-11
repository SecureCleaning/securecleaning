import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import CleanerScopeRoomGrid from '../src/components/products/CleanerScopeRoomGrid.tsx'

const firstRoom = {
  type: 'office', label: 'Reception', description: 'Entry seating', quantity: 2, size: 12, floor: 1,
  tasks: ['Vacuum floors', { label: 'Dust shelves', cadence: 'monthly' }],
  selectedOptions: ['Wipe door glass'],
}
const secondRoom = { ...firstRoom, label: 'Break room', quantity: 1, size: 0, floor: 2, tasks: [], selectedOptions: [] }
const scope = {
  formatVersion: 1, state: 'NSW', suburb: 'Sydney', premisesType: 'office', floorArea: 36, floors: 2,
  frequency: 'weekly', timePreference: 'after_hours', estimatedHours: 1, summary: 'Office cleaning',
  rooms: [firstRoom, secondRoom], selectedOptions: [],
}

function render(props) {
  return renderToStaticMarkup(React.createElement(CleanerScopeRoomGrid, props))
}

test('cleaner and staff grids show escaped full-width headings in saved room order', () => {
  for (const preview of [false, true]) {
    const html = render({ preview, scope: {
      ...scope, sectionTitles: [
        { label: 'Ground & entry', beforeRoomIndex: 0 },
        { label: 'Level <2>', beforeRoomIndex: 1 },
        { label: 'Optional follow-up', beforeRoomIndex: 2 },
      ],
    } })
    const section = preview ? 'h4' : 'h3'
    const room = preview ? 'h5' : 'h4'
    assert.match(html, new RegExp(`<${section} class="col-span-full[^>]*>Ground &amp; entry</${section}>`))
    for (const label of ['Ground &amp; entry', 'Reception', 'Level &lt;2&gt;', 'Break room', 'Optional follow-up']) {
      assert.equal(html.split(label).length - 1, 1, label)
    }
    assert.match(html, /Ground &amp; entry.*Reception.*Level &lt;2&gt;.*Break room.*Optional follow-up/)
    assert.match(html, new RegExp(`<${room}[^>]*>Reception · Qty 2</${room}>`))
    assert.doesNotMatch(html, /Level <2>/)
  }
})

test('scopes without headings keep their room details, task labels and cadence formatting', () => {
  const publicView = render({ scope, formatCadence: (cadence) => cadence === 'monthly' ? 'Monthly' : 'Every clean' })
  const preview = render({ scope, preview: true })
  assert.match(publicView, /<h3 class="font-bold">Reception · Qty 2<\/h3>/)
  assert.match(preview, /<h4 class="font-semibold">Reception · Qty 2<\/h4>/)
  for (const html of [publicView, preview]) {
    assert.doesNotMatch(html, /col-span-full|0 sqm/)
    assert.match(html, /12 sqm each · Floor 1.*Entry seating.*Vacuum floors.*Every clean.*Dust shelves.*Monthly.*Wipe door glass.*Break room.*Floor 2/)
  }
})
