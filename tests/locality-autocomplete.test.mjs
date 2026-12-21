import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  australianLocalities,
  getAustralianLocalitySuggestions,
  getNominatimLocalitySuggestions,
} from '../src/lib/australianLocalities.ts'
import { publicServiceOptions } from '../src/lib/publicServiceOptions.ts'

const root = fileURLToPath(new URL('..', import.meta.url))

test('Parramatta search returns the actual NSW suburb and postcode', () => {
  const [suggestion] = getAustralianLocalitySuggestions({ query: 'parramatta', state: 'NSW' })

  assert.deepEqual(suggestion, {
    suburb: 'Parramatta',
    postcode: '2150',
    city: 'Sydney',
    state: 'NSW',
    latitude: -33.82,
    longitude: 151.01,
  })
})

test('bundled locality coverage includes every delivery area in the approved NSW and VIC snapshot', () => {
  assert.equal(australianLocalities.filter(({ state }) => state !== 'QLD').length, 7896)
  assert.equal(australianLocalities.filter(({ state }) => state === 'NSW').length, 4750)
  assert.equal(australianLocalities.filter(({ state }) => state === 'VIC').length, 3146)
  assert.ok(australianLocalities.every(({ postcode }) => /^\d{4}$/.test(postcode)))
})

test('locality matches include coordinates when the source provides them and preserve missing values safely', () => {
  const [preston] = getAustralianLocalitySuggestions({ query: 'preston', state: 'VIC' })
  assert.deepEqual(preston, {
    suburb: 'Preston',
    postcode: '3072',
    city: 'Melbourne',
    state: 'VIC',
    latitude: -37.74,
    longitude: 145.03,
  })
  assert.equal(australianLocalities.filter(({ state, latitude, longitude }) => state !== 'QLD' && (latitude === undefined || longitude === undefined)).length, 247)
})

test('postcode search remains bounded to the selected state', () => {
  const suggestions = getAustralianLocalitySuggestions({ query: '3121', state: 'VIC' })

  assert.deepEqual(suggestions.map(({ suburb }) => suburb), [
    'Burnley',
    'Burnley North',
    'Cremorne',
    'Richmond',
    'Richmond East',
    'Richmond North',
    'Richmond South',
  ])
  assert.ok(suggestions.every(({ postcode, state }) => postcode === '3121' && state === 'VIC'))
  assert.equal(getAustralianLocalitySuggestions({ query: '3121', state: 'NSW' }).length, 0)
})

test('remote locality parsing does not substitute the metropolitan city for the suburb', () => {
  const suggestions = getNominatimLocalitySuggestions([{
    name: 'City of Parramatta Council',
    address: {
      city: 'Sydney',
      state: 'New South Wales',
      'ISO3166-2-lvl4': 'AU-NSW',
      postcode: '2150',
    },
  }], { query: 'parramatta', state: 'NSW' })

  assert.deepEqual(suggestions, [{
    suburb: 'Parramatta',
    postcode: '2150',
    city: 'Parramatta',
    state: 'NSW',
  }])
})

test('remote postcode results retain their locality and reject another state', () => {
  const results = [{
    name: '2150',
    address: {
      postcode: '2150',
      town: 'Parramatta',
      state: 'New South Wales',
      'ISO3166-2-lvl4': 'AU-NSW',
    },
  }]

  assert.equal(getNominatimLocalitySuggestions(results, { query: '2150', state: 'VIC' }).length, 0)
  assert.equal(getNominatimLocalitySuggestions(results, { query: '2150', state: 'NSW' })[0].suburb, 'Parramatta')
})

test('customer locality forms ask for state before address and suburb search', () => {
  const bookingForm = readFileSync(`${root}/src/components/booking/BookingForm.tsx`, 'utf8')
  const quoteStep = readFileSync(`${root}/src/components/quote/StepOne.tsx`, 'utf8')
  const addressSearch = readFileSync(`${root}/src/components/booking/AddressAutocomplete.tsx`, 'utf8')
  const localitySearch = readFileSync(`${root}/src/components/shared/LocalityAutocomplete.tsx`, 'utf8')

  assert.match(bookingForm, /label="State" options=\{stateOptions\} placeholder="Select state…"/)
  assert.ok(bookingForm.indexOf('label="State"') < bookingForm.indexOf('<AddressAutocomplete'))
  assert.match(bookingForm, /\.\.\.publicServiceOptions/)
  assert.match(quoteStep, /\.\.\.publicServiceOptions/)
  assert.deepEqual(publicServiceOptions.map(option => option.value), ['melbourne', 'sydney'])
  assert.match(quoteStep, /label="State"/)
  assert.match(addressSearch, /Select a state first/)
  assert.match(localitySearch, /Select a state first/)
})

test('locality search display follows saved suburb and postcode changes', () => {
  const localitySearch = readFileSync(`${root}/src/components/shared/LocalityAutocomplete.tsx`, 'utf8')

  assert.match(localitySearch, /useState\(\(\) => formatLocalityQuery\(suburb, postcode\)\)/)
  assert.match(
    localitySearch,
    /useEffect\(\(\) => \{\s*setQuery\(formatLocalityQuery\(suburb, postcode\)\)\s*\}, \[suburb, postcode\]\)/
  )
  assert.doesNotMatch(localitySearch, /suburb && postcode && !query/)
})
