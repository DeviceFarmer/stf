export interface IosOwner {
  email: string
  name: string
  group: string
  reservationId?: string | null
}

export {authorizeScreen} from '../../util/screen-access.js'
