# Docker

The **Docker** page manages the containers, images, volumes, networks and Compose stacks on the server. If Docker is not installed, the page offers to install it. The official package repository is added, and the existing services and files do not change.

If you will install a ready-made app, the [App store](store.md) needs less work. If you will install PostgreSQL, MySQL, MariaDB, MongoDB, Redis or Valkey, the [Databases](databases.md) page needs less work. Both install a container and also appear here.

## Containers

All the containers on the server are listed. The ones the panel manages carry a label. When you press a container, its logs, environment variables, connected sites and console open.

- **Create container…** downloads the image if needed and starts the container in the panel's `atc` network. Published ports can be reached only from the server itself (`127.0.0.1`). To open one to the outside, connect a domain name with **Add site…** from the menu.
- **Edit…** creates the container again with the same name, and with the image it runs unless you change the image name. **Download and apply updates…** does the same with the current version of the image. In both, the data in volumes is kept, and what was written inside the container itself is deleted. For this reason, always keep persistent data in a volume.
- If the **Memory limit** is empty, there is no limit. The system kills a container that goes over the limit.
- Database containers are managed from the **Databases** page.

## Images

**Pull image…** downloads from Docker Hub or from an image registry whose name you write. An image that a container uses cannot be deleted.

## Volumes

The containers' persistent data is in volumes. Deleting a volume deletes the data in it for good. A volume that a container uses cannot be deleted. Which volumes are included in a backup: [Backups](backups.md#the-parts-of-a-backup).

## Networks

Containers on the same network reach each other by name. You can also create a network that has no way out to the outside. Docker cannot change a network in place: editing deletes the network and creates it again with the new settings, and it cannot be done while a container is connected. A stopped container counts as connected too: without its network it could not start again. The built-in networks and the panel's `atc` network cannot be deleted.

Every stack and every store app has a network of its own. By itself, Docker has room for about thirty networks. A Docker that the panel installed has room for more than five hundred. On a server installed with 1.93.10 or earlier, this applies after Docker is restarted once. If Docker was there before the panel, or you changed its settings file, add the ranges to `/etc/docker/daemon.json` yourself with `default-address-pools`.

## Stacks

A stack is one or more containers defined by a Docker Compose file. You paste the file into the **Create stack…** window. The panel checks it, writes it to the server and starts it.

- **A port written without an address** (`8080:80`) is opened only on `127.0.0.1`. To open it to every address, write `0.0.0.0:8080:80`. Docker lets this port pass before the firewall.
- **What is refused**: settings that give a container root rights on the server. `privileged`, the server's network (`network_mode: host`), the Docker socket (`docker.sock`) and mounting folders outside the stack's folder are among them.
- **Settings taken from other files** (`include`, `extends`, `env_file`, `label_file`) go through the same check. The panel reads the files once and gives Compose the versions it has checked. Even if the file changes while it starts, the checked version is used.
- **When a start counts as done**: the panel watches the services. If a service of the file has no container, did not start or does not stay up, the job ends with an error. If the services run but a health check has not settled in two minutes, the job is shown as **Completed, not ready** and names those services. Nothing is rolled back.
- **A service that ends by itself**: if a service ends without an error and the file does not say that it stays, the job succeeds and the log names the service. Add `restart: unless-stopped` or a health check to a service that is meant to keep running. Its end then counts as an error.
- **Network access…** limits which databases and stacks of this server the stack may use, and where it may connect to on the internet and in your network: [Services on this server](apps.md#services-on-this-server) and [Outgoing traffic](apps.md#outgoing-traffic).
- **Download and apply updates…** creates again only the containers whose image has changed.
- **Stop…** removes the containers. The files and volumes stay, and they come back with **Start…**. **Delete…** removes the file too. The data in volumes is deleted only if you choose it separately.

## App from a repository

You can install an app from a Git repository that has a `Dockerfile` in its root or in a subfolder. The branch icon in the **Stacks** tab opens the **Create from repository…** window. The name, the repository, the place of the Dockerfile and the port the app listens on are enough. The panel downloads the repository, builds the image on this server and starts the container. To run a project written with Node or PHP without a Dockerfile, use the [Apps](apps.md) page.

### Python and Go: no Dockerfile needed

For a Python or Go project without a Dockerfile the panel writes one. The file it wrote is shown in the deploy log. To change it, copy it from there into the repository. If the repository has a `Dockerfile`, that one is always used.

| | How it is recognised | How it is installed and started |
| --- | --- | --- |
| Python | `requirements.txt`, `pyproject.toml`, `Pipfile` or `manage.py` | The packages are installed with the tool of the project (pip, uv, Poetry, Pipenv). If a `Procfile` has a `web:` line, that runs. If not, Django, FastAPI, Starlette, Litestar, Quart, Flask and Streamlit are recognised. If it is none of them, the first of `main.py`, `app.py`, `server.py`, `application.py`, `run.py` and `api.py` at the top is run. With Django, `migrate` runs first at every start. |
| Go | `go.mod` | The program at the top is built, or else the one in `cmd/`. |

- The app must listen on the port in the variable `PORT` and on the address `0.0.0.0`. For the frameworks it recognises, the panel sets this itself.
- The Python version comes from `.python-version`, `runtime.txt` or the range the project asks for. If there is none, 3.13 is used.
- The program does not run as root in the container but with an account of its own, and it can write to the kept folders. Put data such as an SQLite file into a kept folder.
- If there is more than one Go program in `cmd/`, the one with the name of the module is chosen, or else the one named `server`, `web`, `api` or `app`.

The app appears in the stacks list. When you press its name, its own page opens.

- **Deploy**: the repository and branch, the **Deploy from git…** button, [automatic deploy](apps.md#setting-up-automatic-deploy) with push, and the sites that go to the app. For a private repository that has no connected account, the panel produces a key. Add the key to the repository as a read-only deploy key and start the deploy.
- **Releases**: every deploy is an image. **Roll back…** starts the old image without building it again, with the settings that release ran with. The saved settings do not change and take effect at the next deploy. The **Kept releases** value in Settings › Maintenance sets how many images are kept. The running image is never deleted.
- **Settings**: folder, Dockerfile path, port, memory limit, health check path, environment variables, kept folders and networks. A change takes effect at the next deploy. **Put the image into the backup too** applies from the next backup on.

What you need to know:

- **During the build**, the old container keeps running. When the build ends, the container is replaced by the new one, and the app does not answer for a few seconds. If the new container closes, or if the health check path does not answer with a code of 200–399 within 60 seconds, the previous image comes back with its own settings and passes the same check. If the panel or the server stops during a deploy, the panel cleans up the unfinished deploy when it starts, brings the previous release back if needed, and notifies you. If the previous release cannot be brought back in an ordinary deploy, that joins the same queue. If bringing it back fails, the panel tries four more times, after 1, 2, 4 and 8 minutes. If none works, it starts over an hour later. The tries end when the app works, when a new deploy succeeds or when you change the stack yourself.
- **Data:** everything written inside the container is deleted at a deploy. Write the folders where the app writes data in the **Kept folders** field. Each becomes a volume and is included in the backup.
- **Port:** the app must listen on the `0.0.0.0` address. The panel also gives the port you chose in the `PORT` variable. The port is not opened outside the server. Connect the domain name with **Add site…**.
- **Database:** if the app is in the `atc` network, it reaches the databases in the panel by their names. The network is selected by default.
- **Variables** are given only to the running container. No value is sent for `ARG` and `RUN --mount=type=secret` in the Dockerfile.
- **Security:** the Dockerfile commands run in the build container. The memory and CPU limit is shared with the other background jobs. Still, install only repositories that you trust.
- **Restoring from a backup:** the backup carries the app's settings and data. It carries the image only if **Put the image into the backup too** is on. When it is on you get a **full recovery**, when it is off an **approximate recovery**; the contents page of a backup says which one it is for each app.
  - When it is on, the restore brings the very image that ran that day out of the backup. Whether it is the same is checked by what the image holds, not by its name: if another image on the server has that name, it is left alone, and the one in the backup comes under a new release name. Each new release can take as much room in the backup as the image is large. If the backup comes from another processor architecture, the image is built again.
  - When it is off and the image is not on the server, the image is built again from the commit in the backup, with the Dockerfile path and the base images of that day. For this reason the repository must be reachable. If the Dockerfile downloads packages during the build, they may come in today's versions. So this way does not guarantee exactly the same image.
  - If that commit is no longer in the repository, or a base image is no longer in its registry, the restore stops before it starts. If **Use a newer version if needed** is on, the image is built from what there is today, under a new release name, and the panel notifies you.
  - Pinning the base images needs Docker's BuildKit builder (the buildx plugin). Without the plugin the panel cannot know which base images were used: the image is built from the same commit on today's base images, under a new release name, and the panel notifies you. A release whose base images are recorded is not built on a server without the plugin, and the error says why.
- The panel writes this stack's compose file. The file is not edited by hand, and **Download and apply updates…** is not shown. The new base image is taken at every deploy.

## Settings

- **Docker daemon**: the version, the state, and whether the containers keep running while Docker restarts. If Docker's settings file was written before the panel, the panel does not touch it and shows the line to add.
- **Private registry accounts**: the accounts of image registries that ask for a sign-in. They are used when downloading images, in stacks and in the update check. Enter an access key that has only read permission instead of the account's password. A Docker Hub account also raises the download limit.
- **Cleanup**: deletes untagged or unused images, the build cache, stopped containers or unused volumes. **Everything** deletes all of them together. Deleting an unused volume also deletes the data in it, and the window names the volumes that will be deleted. The volume of a stopped container stays in this clean-up, even though the container is deleted. Unnamed volumes that hold database data (PostgreSQL, MySQL, MongoDB, SQLite, Redis and the like) stay as well, and so do volumes that could not be read or are too large to look through. The window tells how many, and you delete the ones you do not need from the **Volumes** list. If what would be deleted changes after the window opened, nothing is deleted and the current list is shown again. Images are deleted one by one, by the list counted in the window. Docker does not let the build cache be deleted piece by piece: all records not in use at that moment go, and the window says so. Looking into the unnamed volumes takes 45 seconds at most. If it does not end by then, the rest counts as unread and is not deleted. Closing the window stops the reading. Items that Docker refuses to delete are listed with their reasons. When the size of the images is given as two numbers, the first is what is freed for certain, and the difference is the layers that images share. The images of the app releases that the panel built and the panel's databases are kept.
