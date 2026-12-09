
import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error('Supabase connection details are missing. Check your .env file.')
}

export const supabase = createClient(
  supabaseUrl,
  supabasePublishableKey
)
