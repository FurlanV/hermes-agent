import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useOwnReorder } from './reorder'

afterEach(cleanup)

function Panel({ reorder }: { reorder: (ids: string[]) => void }) {
  const [around, own] = useOwnReorder(reorder)

  return (
    <>
      <div data-session-unpin-drop="" data-testid="projects" />
      <div ref={around}>
        <div data-session-unpin-drop="" data-testid="chats" />
      </div>
      <button onClick={() => own?.(['b', 'a'])} type="button">
        reorder
      </button>
    </>
  )
}

const box = (id: string, top: number, bottom: number) => {
  screen.getByTestId(id).getBoundingClientRect = () => ({ bottom, left: 0, right: 200, top }) as DOMRect
}

describe('the order of a section after a drag (F24)', () => {
  it.each([
    ['in the section', 100, 400, 1],
    ['below its last row', 100, 900, 1],
    ['on another section', 100, 100, 0],
    ['outside the panel', 600, 400, 0]
  ])('for a drop %s', (_where, clientX, clientY, calls) => {
    const reorder = vi.fn()
    render(<Panel reorder={reorder} />)
    box('projects', 50, 290)
    box('chats', 300, 600)
    fireEvent(window, new MouseEvent('pointerup', { clientX, clientY }))
    fireEvent.click(screen.getByText('reorder'))
    expect(reorder).toHaveBeenCalledTimes(calls)
  })

  it('changes with the keyboard wherever the pointer was last', () => {
    const reorder = vi.fn()
    render(<Panel reorder={reorder} />)
    fireEvent(window, new MouseEvent('pointerup', { clientX: 900, clientY: 900 }))
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    fireEvent.click(screen.getByText('reorder'))
    expect(reorder).toHaveBeenCalledWith(['b', 'a'])
  })
})
