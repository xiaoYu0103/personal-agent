// Single policy for the local index, published snapshot and proposed edits.
export function layer(file: string) {
  if (file === 'MEMORY.md') return 'context'
  if (
    !file.endsWith('.md') ||
    /[\x00-\x1f\\:]/.test(file) ||
    file.split('/').some((part) => !part || part.startsWith('.') || /[ .]$/.test(part))
  )
    return
  const [root, name] = file.split('/')
  if (name && (root === 'journal' || root === 'notes' || root === 'wiki')) return root
}
