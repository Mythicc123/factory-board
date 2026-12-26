// "Checked 3 s ago": the header's sign that the board is still being read. It ticks on the drawing's own
// clock and asks the hooks module for the time of the last read each second, so when that module or its
// reads stop, this says so. A loop that only looked busy would hide a frozen board.
import type { ClientModule } from 'claude-code'

import type { FactoryBoardLife } from '../types'

/** `ticks` since the add-on last answered; `drawn` since this was first drawn. */
type State = { clock: { now: number; ticks: number; drawn: number } }

const TICK = 1000
/** Opening the board starts the reads: give the first one this many ticks before calling it stopped. */
const GRACE = 3

const Life: ClientModule<FactoryBoardLife, State> = (props, surface) => {
  const { Box, Text } = surface.elements
  const clock = surface.state?.clock ?? { now: -1, ticks: 0, drawn: 0 }
  if (props.now !== clock.now) {
    clock.now = props.now
    clock.ticks = 0
  }
  if (surface.state === undefined) {
    surface.setState({ clock })
    surface.every(TICK, () => {
      clock.ticks += 1
      clock.drawn += 1
      surface.setState({ clock })
      surface.post('last read?')
    })
  }
  const age = Math.max(0, props.now - props.readAt) + clock.ticks * TICK
  if (age > props.limit && clock.drawn < GRACE) {
    return (
      <Box gap={1}>
        <Text size="caption" color={props.colors.dim}>●</Text>
        <Text size="caption" color={props.colors.words}>Checking</Text>
      </Box>
    )
  }
  if (age > props.limit) {
    return (
      <Box gap={1}>
        <Text size="caption" weight="semibold" color={props.colors.stopped}>■</Text>
        <Text size="caption" weight="semibold" color={props.colors.stopped}>{props.at ? `Not updating since ${props.at}` : 'Not updating'}</Text>
      </Box>
    )
  }
  const seconds = Math.floor(age / TICK)
  // By the clock and not by the count, which goes from 4 to 0.
  const isDim = !surface.isMotionReduced && (Math.floor(props.now / TICK) + clock.ticks) % 2 === 1
  return (
    <Box gap={1}>
      <Text size="caption" color={isDim ? props.colors.dim : props.colors.lit}>●</Text>
      <Text size="caption" color={props.colors.words}>{`Checked ${seconds} s ago`}</Text>
    </Box>
  )
}

export default Life
