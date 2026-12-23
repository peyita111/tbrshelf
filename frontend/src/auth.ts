import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

// These values identify the project; the publishable key is safe in the browser.
export const supabase = supabaseUrl && publishableKey
  ? createClient(supabaseUrl, publishableKey)
  : null
