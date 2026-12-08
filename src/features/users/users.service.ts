import { doc, getDocFromServer, serverTimestamp, updateDoc } from 'firebase/firestore'
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage'
import { db, storage } from '../../firebase/firebase.config'
import type { UserProfile } from '../../types/domain'
const requireDb=()=>{if(!db)throw new Error('Firebase is not configured');return db}
export const usersService={
  async getOwn(id: string) {
    const snapshot = await getDocFromServer(doc(requireDb(), 'users', id))
    if (!snapshot.exists()) throw new Error('Your profile could not be found.')
    return snapshot.data() as UserProfile
  },
  async saveOwnText(id: string, text: Pick<UserProfile, 'bio' | 'location'>) {
    await updateDoc(doc(requireDb(), 'users', id), { ...text, profileTextSaved: true, updatedAt: serverTimestamp() })
  },
  async uploadAvatar(id:string,file:File){if(!storage)throw new Error('Firebase Storage is not configured');const object=ref(storage,`avatars/${id}/${crypto.randomUUID()}-${file.name}`);await uploadBytes(object,file,{contentType:file.type});return getDownloadURL(object)},
}
