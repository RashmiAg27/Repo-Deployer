const { exec } = require('child_process')
const path = require('path')
const fs = require('fs')
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3')
const mime = require('mime-types')
const Redis = require('ioredis')


const publisher = new Redis('')


const s3Client = new S3Client({
    region: '',
    credentials: {
        accessKeyId: '',
        secretAccessKey: ''
    }
})

const PROJECT_ID = process.env.PROJECT_ID
const DEPLOYMENT_ID = process.env.DEPLOYMENT_ID
const STREAM_KEY = `stream:logs:${DEPLOYMENT_ID}`
const CHANNEL = `logs:${DEPLOYMENT_ID}`
const STREAM_TTL_SECONDS = 60 * 60 * 24

// Events are appended to a Redis Stream (durable, replayable by id) and then pushed live
// on pub/sub with the same id. Calls are chained so stream order == live order.
let queue = Promise.resolve()

function publishEvent(log, type = 'log') {
    queue = queue.then(async () => {
        try {
            const id = await publisher.xadd(STREAM_KEY, '*', 'type', type, 'log', log)
            await publisher.publish(CHANNEL, JSON.stringify({ id, type, log }))
        } catch (err) {
            console.error('publish failed', err)
        }
    })
    return queue
}

const publishLog = log => publishEvent(log, 'log')

async function finish(type, message) {
    await publishEvent(message, type)
    await publisher.expire(STREAM_KEY, STREAM_TTL_SECONDS)
    publisher.quit()
}

async function uploadOutput() {
    const distFolderPath = path.join(__dirname, 'output', 'dist')
    const distFolderContents = fs.readdirSync(distFolderPath, { recursive: true })

    publishLog(`Starting to upload`)
    for (const file of distFolderContents) {
        const filePath = path.join(distFolderPath, file)
        if (fs.lstatSync(filePath).isDirectory()) continue;

        console.log('uploading', filePath)
        publishLog(`uploading ${file}`)

        const command = new PutObjectCommand({
            Bucket: 'vercel-clone-outputs',
            Key: `__outputs/${PROJECT_ID}/${file}`,
            Body: fs.createReadStream(filePath),
            ContentType: mime.lookup(filePath)
        })

        await s3Client.send(command)
        publishLog(`uploaded ${file}`)
        console.log('uploaded', filePath)
    }
}

async function init() {
    console.log('Executing script.js')
    publishLog('Build Started...')
    const outDirPath = path.join(__dirname, 'output')

    const p = exec(`cd ${outDirPath} && npm install && npm run build`)

    p.stdout.on('data', function (data) {
        console.log(data.toString())
        publishLog(data.toString())
    })

    // npm writes warnings and build errors to stderr
    p.stderr.on('data', function (data) {
        console.error(data.toString())
        publishLog(`error: ${data.toString()}`)
    })

    p.on('close', async function (code) {
        if (code !== 0) {
            console.log('Build Failed', code)
            return finish('failed', `Build failed with exit code ${code}`)
        }

        console.log('Build Complete')
        publishLog(`Build Complete`)
        try {
            await uploadOutput()
        } catch (err) {
            console.error('Upload failed', err)
            return finish('failed', `Upload failed: ${err.message}`)
        }
        console.log('Done...')
        return finish('done', 'Done')
    })
}

init()
