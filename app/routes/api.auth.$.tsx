import { data, type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router'
import { getAuth, getUserCount } from '#/lib/auth.server'
import { clientIp, isRateLimited, tooManyRequests } from '#/lib/rate-limit.server'

// Auth endpoints that check a password or create an account
const LIMITED_PATHS = ['/sign-in', '/sign-up', '/change-password', '/change-email', '/reset-password', '/request-password-reset', '/forget-password']

async function handleAuthRequest(request: Request, context: any) {
    const env = context.cloudflare.env
    const auth = getAuth({ database: env.DB })
    const url = new URL(request.url)
    const authPath = url.pathname.replace(/^\/api\/auth/, '').replace(/\/+$/, '').toLowerCase()

    if (request.method === 'POST' && LIMITED_PATHS.some((path) => authPath.startsWith(path))) {
        if (await isRateLimited(env, 'AUTH_LIMITER', `auth:${clientIp(request)}`)) {
            return tooManyRequests('Too many attempts. Please wait a minute and try again.')
        }
    }

    // Only one account is allowed: once it exists, sign-up is closed.
    // A database trigger (migration 0009) enforces this even for simultaneous requests.
    if (authPath.startsWith('/sign-up')) {
        const userCount = await getUserCount({ database: env.DB })

        if (userCount > 0) {
            return data({
                success: false,
                message: "An account already exists. Please login instead.",
                error: "SIGNUP_DISABLED"
            }, { status: 403 })
        }
    }

    return auth.handler(request)
}

export async function loader({ request, context }: LoaderFunctionArgs) {
    return handleAuthRequest(request, context)
}

export async function action({ request, context }: ActionFunctionArgs) {
    return handleAuthRequest(request, context)
}
