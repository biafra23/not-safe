import type { DateLabel, SafeMessageDateLabel } from '@safe-global/safe-gateway-typescript-sdk'
import type { ReactElement } from 'react'

import { formatWithSchema } from '@/utils/date'

import css from './styles.module.css'

type Props = {
  item: DateLabel | SafeMessageDateLabel
  /** Of transactions whose time is not known */
  isEstimate?: boolean
}

const TxDateLabel = ({ item, isEstimate = false }: Props): ReactElement => {
  return (
    <div className={css.container}>
      <span>
        {isEstimate && 'about '}
        {formatWithSchema(item.timestamp, 'MMM d, yyyy')}
      </span>
    </div>
  )
}

export default TxDateLabel
