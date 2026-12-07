// Swipe down to close the phone sheet (≤ 640px). The header is the drag zone (the grid keeps
// its own scrolling): the sheet follows the finger 1:1, resists upwards, and on release the
// momentum is projected to choose between closing and snapping back, then a spring takes over
// at the finger's velocity. Grabbing the sheet mid-motion (spring or entrance) catches it there.
// The panel only gets a transform while it's dragged or springing: the context menu is closed
// first, so the transform can't offset it (see CLAUDE.md).

const PHONE = '(max-width: 640px)'
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

export type Sheet = {
    // Stop any spring and drop the inline styles (before the dialog closes or reopens).
    reset(): void
}

type Options = {
    signal: AbortSignal
    onStart(): void
    onDismiss(): void
}

// Apple's momentum projection (Designing Fluid Interfaces): where a flick at `velocity` px/s ends.
const project = (velocity: number, decelerationRate = .998): number =>
    velocity / 1000 * decelerationRate / (1 - decelerationRate)

// Progressive resistance past a boundary: the further out, the less the sheet follows.
const rubberband = (overshoot: number, dimension: number, constant = .55): number =>
    overshoot * dimension * constant / (dimension + constant * Math.abs(overshoot))

export const mountSheet = (panel: HTMLElement, handle: HTMLElement, {signal, onStart, onDismiss}: Options): Sheet => {
    let y = 0
    let frame = 0

    const apply = () => {
        panel.style.transform = `translateY(${y}px)`
        // Read by the ::backdrop to fade with the drag (browsers where it inherits from the panel).
        panel.style.setProperty('--ml-sheet-progress', String(Math.min(Math.max(y / panel.offsetHeight, 0), 1)))
    }

    const reset = () => {
        cancelAnimationFrame(frame)
        frame = 0
        y = 0
        panel.style.removeProperty('transform')
        panel.style.removeProperty('--ml-sheet-progress')
    }

    // Spring in Apple's terms: `response` (s, how fast it gets there), `damping` (1 = no bounce).
    const spring = (target: number, velocity: number, response: number, damping: number, done?: () => void) => {
        cancelAnimationFrame(frame)
        if (matchMedia(REDUCED_MOTION).matches) {
            y = target
            apply()
            done?.()
            return
        }
        const stiffness = (2 * Math.PI / response) ** 2
        const friction = 4 * Math.PI * damping / response
        let last = performance.now()
        const step = (now: number) => {
            // Fixed sub-steps: stable on slow frames and on 120 Hz screens alike.
            let elapsed = Math.min((now - last) / 1000, .064)
            last = now
            while (elapsed > 0) {
                const dt = Math.min(elapsed, 1 / 240)
                velocity += (-stiffness * (y - target) - friction * velocity) * dt
                y += velocity * dt
                elapsed -= dt
            }
            if (Math.abs(velocity) < 5 && Math.abs(y - target) < .5) {
                y = target
                apply()
                frame = 0
                done?.()
                return
            }
            apply()
            frame = requestAnimationFrame(step)
        }
        frame = requestAnimationFrame(step)
    }

    handle.addEventListener('pointerdown', (event: PointerEvent) => {
        if (!matchMedia(PHONE).matches || !event.isPrimary || event.button !== 0
            || (event.target as HTMLElement).closest('button, input, a')) {
            return
        }
        event.preventDefault()
        onStart()

        // Start from what's on screen (presentation value): a running spring or the entrance
        // animation (transform, or "bottom" without popover support) is caught where it is.
        const style = getComputedStyle(panel)
        cancelAnimationFrame(frame)
        frame = 0
        y = new DOMMatrix(style.transform === 'none' ? '' : style.transform).m42 - (parseFloat(style.bottom) || 0)
        panel.getAnimations().forEach(animation => animation.cancel())
        apply()

        const height = panel.offsetHeight
        const grabY = event.clientY - y
        // Recent positions, for the release velocity.
        const history: { t: number, y: number }[] = [{t: event.timeStamp, y}]

        const move = (e: PointerEvent) => {
            const offset = e.clientY - grabY
            // Upwards it tends to 96px: the CSS paints 6rem of surface under the sheet.
            y = offset < 0 ? -rubberband(-offset, 96) : offset
            history.push({t: e.timeStamp, y})
            while (history.length > 2 && e.timeStamp - history[0].t > 100) {
                history.shift()
            }
            apply()
        }
        const end = (e: PointerEvent) => {
            handle.removeEventListener('pointermove', move)
            handle.removeEventListener('pointerup', end)
            handle.removeEventListener('pointercancel', end)
            const first = history[0]
            const last = history[history.length - 1]
            // A finger that stopped before lifting carries no velocity.
            const velocity = e.type === 'pointerup' && last.t > first.t && e.timeStamp - last.t < 80
                ? (last.y - first.y) / (last.t - first.t) * 1000
                : 0
            if (y + project(velocity) > height / 2) {
                // Off screen, at the finger's velocity; no bounce once it's gone.
                spring(height, Math.max(velocity, 0), .3, 1, onDismiss)
            } else {
                // Back up, a slight bounce: the gesture carried momentum.
                spring(0, velocity, .3, .8, () => {
                    panel.style.removeProperty('transform')
                    panel.style.removeProperty('--ml-sheet-progress')
                })
            }
        }
        handle.setPointerCapture(event.pointerId)
        handle.addEventListener('pointermove', move)
        handle.addEventListener('pointerup', end)
        handle.addEventListener('pointercancel', end)
    }, {signal})

    return {reset}
}
