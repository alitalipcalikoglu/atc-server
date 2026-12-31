# Files

The **Files** button at the top of the menu opens the folders on the server in a window. The file view on the pages of apps and sites is the same window, and it starts from that folder.

- **Upload…**: drag and drop files, or choose them. If there is a file with the same name, it asks before overwriting. An upload that is cut off halfway does not touch the file in place.
- **Editing**: text files up to 256 KB open in the editor. If the file changed on the disk while you were editing, saving stops and tells you. Overwriting needs a separate confirmation. Download files that are larger or are not text.
- **Copy…**, **Move…**, **Rename…**: if an item with the same name exists at the target, the action is refused.
- **Compress…** makes a `zip` or `tar.gz` archive from the selected items. **Extract…** unpacks an archive into the folder you choose. Files with the same names may be overwritten. An archive that would take more than 2 GB and also more than 100 times its own size is not opened. The archive is put in place when it is ready. A job that is cut off halfway leaves no files behind.
- **Permissions…**: the permission mode (`755`, `0644`), owner and group. If you want, it applies to everything inside.
- **Delete…** is permanent. There is no trash. A folder with another disk mounted inside it is not deleted, moved or renamed. Disconnect the disk first.

The window has an address that opens it in a folder, and you can bookmark it: `/?open=files&path=/srv`.

The panel refuses to delete or move the system's core folders. Folders with very many items are shown without sorting. Find what you look for with **Search this folder…**.

Copying, moving, compressing and extracting continue in the background, and you can close the window. These jobs do not start when disk space is low: [When disk space runs low](server.md#when-disk-space-runs-low).
