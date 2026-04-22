import jwt

def authenticate_token(token):
    # Define the secret key used for signing the JWT
    SECRET_KEY = 'your_secret_key_here'

    try:
        # Verify the token using the secret key and decode it to get the payload
        payload = jwt.decode(token, SECRET_KEY, algorithms=['HS256'])
        
        # Return a dictionary containing user information if the token is valid
        return {
            'user_id': payload['user_id'],
            'username': payload['username']
        }
    except jwt.ExpiredSignatureError:
        # Handle expired tokens
        return {'error': 'Token has expired'}
    except jwt.InvalidTokenError:
        # Handle invalid tokens
        return {'error': 'Invalid token'}
