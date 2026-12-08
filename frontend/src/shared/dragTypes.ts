/// What a native drag carries, by its DataTransfer types (readable during
/// dragover, unlike the data itself).
const carries = (e: DragEvent, type: string) => !!e.dataTransfer?.types.includes(type);

export const isCardDrag = (e: DragEvent) => carries(e, "application/card-id");
export const isFileDrag = (e: DragEvent) => carries(e, "Files");
