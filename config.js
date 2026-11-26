// Supabase configuration for StartupTracker
const SUPABASE_CONFIG = {
  url: "https://earflvjlifrshjuyyqld.supabase.co",
  anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVhcmZsdmpsaWZyc2hqdXl5cWxkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU3MTIzNDcsImV4cCI6MjExMTI4ODM0N30._HhkzKMFcVNV3oSkywJTxei160ZnVgcwKTcdYlX2rMw"
};

if (typeof window !== 'undefined') {
  window.SUPABASE_CONFIG = SUPABASE_CONFIG;
}
