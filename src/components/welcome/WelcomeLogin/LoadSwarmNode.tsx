import { Button } from '@mui/material'
import { useForm } from 'react-hook-form'
import { setFreedomOnly } from '@/services/ethswarm/status'
import { useAppDispatch, useAppSelector } from '@/store'
import { selectSwarmNode, setSwarmNode } from '@/store/settingsSlice'
import SwarmNodeField, { validateSwarmNode } from '@/components/settings/SwarmNodeField'

type LoadSwarmNodeFormData = {
  swarmNode: string
}

const LoadSwarmNode = ({ onSave }: { onSave: () => void }) => {
  const dispatch = useAppDispatch()
  const swarmNode = useAppSelector(selectSwarmNode)
  const form = useForm<LoadSwarmNodeFormData>({ mode: 'onChange', values: { swarmNode } })

  const onSubmit = form.handleSubmit((data) => {
    // Also where the node is the same as before: it is all that this form is for
    setFreedomOnly(false)
    dispatch(setSwarmNode(data.swarmNode.trim()))
    onSave()
  })

  return (
    <form onSubmit={onSubmit}>
      <SwarmNodeField
        field={form.register('swarmNode', { validate: validateSwarmNode })}
        error={form.formState.errors.swarmNode?.message}
      />

      <Button type="submit" variant="contained" fullWidth sx={{ mt: 2 }} disabled={!form.formState.isValid}>
        Save
      </Button>
    </form>
  )
}

export default LoadSwarmNode
