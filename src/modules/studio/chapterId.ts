let counter = 0

export const newChapterId = (): string => `chapter-${Date.now()}-${(counter += 1)}`
